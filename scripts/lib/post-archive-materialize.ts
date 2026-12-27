import { open, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArchivePage } from './post-archive-parser'
import {
  type ArchiveAccount,
  type ArchivedPost,
  ArchiveFailure,
  type ArchiveReason,
  type ArchiveRetry,
  type ArchiveSource,
  type RowIndex,
  writeAtomicArchive
} from './post-archive-types'

const requestKinds = ['configuration', 'signature', 'rate_limited', 'timeline']
const retryableStatuses = [408, 429, 500, 502, 503, 504]

// エラーは値を直接読まず、データプロパティの記述子だけから分類する（getter や Proxy は信用しない）。
export const classifyArchiveRequestError = (error: unknown) => {
  const unknownFailure: { kind: string; status?: number } = { kind: 'unknown' }
  const fallback = { requestFailure: unknownFailure, retryable: false, retryAfterMs: undefined }
  if (!error || typeof error !== 'object') return fallback
  // 途中で記述子の読み取りが失敗しても、そこまでの結果を残す。
  const partial: { requestFailure: typeof unknownFailure; retryable: boolean; retryAfterMs?: number } = { ...fallback }
  try {
    const kind: unknown = Object.getOwnPropertyDescriptor(error, 'kind')?.value
    const statusDescriptor = Object.getOwnPropertyDescriptor(error, 'status')
    const status: unknown = statusDescriptor?.value
    partial.requestFailure = {
      kind: typeof kind === 'string' && requestKinds.includes(kind) ? kind : 'unknown',
      ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {})
    }
    const transient = Object.getOwnPropertyDescriptor(error, 'transient')?.value === true
    const statusIsData = !statusDescriptor || Object.hasOwn(statusDescriptor, 'value')
    partial.retryable =
      statusIsData &&
      (((kind === 'timeline' || kind === 'rate_limited') &&
        typeof status === 'number' &&
        retryableStatuses.includes(status)) ||
        ((kind === 'timeline' || kind === 'signature') && status === undefined && transient))
    const hint: unknown = Object.getOwnPropertyDescriptor(error, 'retryAfterMs')?.value
    if (typeof hint === 'number' && Number.isSafeInteger(hint) && hint > 0 && hint <= 86400000)
      partial.retryAfterMs = hint
  } catch {
    /* Error getters/proxies are not a diagnostic source. */
  }
  return partial
}

// SQLite の索引を使わない経路で、保存済みページから posts.jsonl を作り直す。
export const materializePostsJsonl = async (options: {
  out: string
  source: ArchiveSource
  locations: string[]
  rows: { get: (id: string) => RowIndex | undefined; readonly size: number }
}) => {
  const { out, source, locations, rows } = options
  const path = join(out, 'posts.jsonl')
  const file = await open(`${path}.tmp`, 'w', 0o600)
  const emitted = { count: 0 }
  const parsePosts = (response: unknown): ArchivedPost[] => {
    try {
      return parseArchivePage(response, source).posts
    } catch {
      return []
    }
  }
  try {
    for (const location of locations) {
      const envelope = JSON.parse(await readFile(join(out, location), 'utf8'))
      for (const [position, post] of parsePosts(envelope.response).entries()) {
        const selected = rows.get(post.id)
        if (selected?.location === location && selected.position === position) {
          await file.writeFile(`${JSON.stringify(post)}\n`)
          emitted.count++
        }
      }
    }
  } finally {
    await file.close()
  }
  if (emitted.count !== rows.size) throw new ArchiveFailure('corrupt_journal')
  await rename(`${path}.tmp`, path)
}

const coverageNote = (source: ArchiveSource, allHistory: boolean) => {
  if (source !== 'list')
    return 'One fixed SearchTimeline range ended under the recorded empirical cursor policy. Historical coverage has not been verified; seeded posts may not reappear in the new query.'
  return allHistory
    ? 'Native List pagination uses explicit Bottom or no next cursor for exhaustion. All returned posts before the captured upper instant were normalized. Historical coverage and timeline ordering have not been verified.'
    : 'Native List pagination uses explicit Bottom or no next cursor for exhaustion. The captured date window was applied locally. Historical coverage and timeline ordering have not been verified.'
}

// checkpoint.json を先に、manifest.json を後に書く。manifest はキーの順番もそのまま出力になる。
export const writeArchiveCheckpointAndManifest = async (snapshot: {
  out: string
  source: ArchiveSource
  allHistory: boolean
  record: Record<string, unknown>
  normalization: Record<string, unknown>
  scopeFingerprint: string
  complete: boolean
  reason?: ArchiveReason
  terminalReason?: string
  pages: number
  nextCursor?: string
  seedPages: number
  posts: number
  accounts: ArchiveAccount[]
  requestsThisRun: number
  outsideWindow: number
  minTimestamp?: string
  maxTimestamp?: string
  queryOldestTimestamp?: string
  topLevelOldestTimestamp?: string
  retriesThisRun: number
  pendingRetry?: ArchiveRetry
  seedMatchedByQuery: number
  seedOnlyPosts: number
  requestFailure?: { kind: string; status?: number }
}) => {
  const { out, source, scopeFingerprint, pages, nextCursor, pendingRetry } = snapshot
  await writeAtomicArchive(join(out, 'checkpoint.json'), JSON.stringify({ scopeFingerprint, pages, nextCursor }))
  const manifest = {
    ...snapshot.record,
    ...snapshot.normalization,
    scopeFingerprint,
    complete: snapshot.complete,
    reason: snapshot.reason === undefined ? 'budget' : snapshot.reason,
    coverageVerified: false,
    terminalReason: snapshot.terminalReason,
    pages,
    seedPages: snapshot.seedPages,
    posts: snapshot.posts,
    accounts: snapshot.accounts,
    requestsThisRun: snapshot.requestsThisRun,
    outsideWindow: snapshot.outsideWindow,
    minTimestamp: snapshot.minTimestamp,
    maxTimestamp: snapshot.maxTimestamp,
    queryOldestTimestamp: snapshot.queryOldestTimestamp,
    ...(source === 'list'
      ? {
          topLevelOldestTimestamp: snapshot.topLevelOldestTimestamp,
          retriesThisRun: snapshot.retriesThisRun,
          ...(pendingRetry ? { retry: pendingRetry } : {})
        }
      : {}),
    seedMatchedByQuery: snapshot.seedMatchedByQuery,
    seedOnlyPosts: snapshot.seedOnlyPosts,
    requestFailure: snapshot.requestFailure,
    coverage: coverageNote(source, snapshot.allHistory)
  }
  await writeAtomicArchive(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2))
}
