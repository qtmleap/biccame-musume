import { createHash } from 'node:crypto'
import { link, rename, rm, writeFile } from 'node:fs/promises'

export type ArchiveScope = { listId: string; from: string; until: string }
export type ArchiveSource = 'search' | 'list'
export type ScopeOptions = { listId?: string; from?: string; until?: string }
export type FailureCode =
  | 'index_incompatible'
  | 'invalid_params'
  | 'locked'
  | 'scope_mismatch'
  | 'missing_journal'
  | 'corrupt_journal'
  | 'output_exists'
const diagnostics: Record<FailureCode, string> = {
  index_incompatible:
    'Cached List index is incompatible. Preserve the output; use an exact approved upgrade bridge or --verify-journal to rebuild explicitly.',
  invalid_params: 'Invalid options, dates or bounds. See --help.',
  locked: 'Output is locked. Confirm its owner has stopped before removing only the lock.',
  scope_mismatch: 'Saved scope or policy differs. Preserve this output and use a new directory.',
  missing_journal: 'Required cache data is missing. Preserve the output and inspect the journal.',
  corrupt_journal: 'Cache data is corrupt or out of sequence. Preserve the output and inspect the journal.',
  output_exists: 'Output already contains data. Use --resume or a new directory.'
}
export class ArchiveFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(diagnostics[code])
  }
}
export const archiveDiagnostic = (error: unknown) =>
  error instanceof ArchiveFailure
    ? `Archive failed [${error.code}]: ${diagnostics[error.code]}`
    : 'Archive failed [unexpected]: check credentials, filesystem access and bot README; no automatic retry.'

export type ArchivedPost = {
  id: string
  createdAt: string
  text: string
  author: { id?: string; name: string; screenName: string }
  replyToStatusId?: string
  replyToUserId?: string
  hashtags: string[]
  url: string
  raw: unknown
}
export type ArchiveReason =
  | 'search_exhausted'
  | 'list_exhausted'
  | 'budget'
  | 'request_failed'
  | 'unsupported_payload'
  | 'repeated_cursor'
  | 'non_advancing'
export type ArchiveResult = {
  complete: boolean
  reason: ArchiveReason
  pages: number
  posts: number
  seedPages: number
  seedMatchedByQuery: number
  seedOnlyPosts: number
  terminalReason?: string
  coverageVerified: false
  queryOldestTimestamp?: string
  topLevelOldestTimestamp?: string
  retriesThisRun?: number
  normalizationMode?: 'all_history' | 'date_window'
  captureScope?: ArchiveScope
  effectiveScope?: { from: string | null; until: string }
  requestFailure?: { kind: string; status?: number }
}
export type ArchiveAccount = { key: string; authorId?: string; screenName: string; posts: number }
export type ArchiveRetry = { attempt: number; delayMs: number; kind: string }
export type ArchiveProgress = {
  date: string
  pages: number
  seedPages: number
  posts: number
  status: 'running' | 'retrying' | 'rebuilding' | ArchiveReason
  retry?: ArchiveRetry
  accounts: ArchiveAccount[]
}
export type ArchiveEnvelope = {
  version: 2
  scopeFingerprint: string
  index: number
  query: string
  requestCursor?: string
  response: unknown
}
export type RowIndex = {
  id: string
  createdAt: string
  author: { id?: string; screenName: string }
  location: string
  position: number
}

export type JsonObject = Record<string, unknown>
const isJsonObject = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value)
export const asJsonObject = (value: unknown): JsonObject => {
  if (!isJsonObject(value)) throw new Error('Unsupported payload')
  return value
}
export const asString = (value: unknown, allowEmpty = false): string => {
  if (typeof value !== 'string' || (!value && !allowEmpty)) throw new Error('Unsupported payload')
  return value
}
export const hashJson = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// 一時ファイル経由で書き込む。exclusive は既存のジャーナルページを上書きしない。
export const writeAtomicArchive = async (path: string, value: string, exclusive = false) => {
  await writeFile(`${path}.tmp`, value, { mode: 0o600 })
  if (exclusive) {
    try {
      await link(`${path}.tmp`, path)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')
        throw new ArchiveFailure('corrupt_journal')
      throw error
    }
    await rm(`${path}.tmp`)
  } else await rename(`${path}.tmp`, path)
}
