import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { prepareSeedSnapshot, type SeedDescriptor, verifySeedSnapshot } from './post-archive-seed'
import {
  ArchiveFailure,
  type ArchiveScope,
  type ArchiveSource,
  asJsonObject,
  asString,
  type ScopeOptions,
  writeAtomicArchive
} from './post-archive-types'
import { LIST_TIMELINE_ENDPOINT } from './timeline/endpoint'
import { dayjs } from './timeline/utils/dayjs'

export const exhaustionPolicy = { version: 1, consecutiveReplacementPairs: 3 }
const date = (value: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ArchiveFailure('invalid_params')
  const timestamp = Date.parse(`${value}T00:00:00+09:00`)
  if (!Number.isFinite(timestamp) || dayjs(timestamp).format('YYYY-MM-DD') !== value)
    throw new ArchiveFailure('invalid_params')
  return dayjs(timestamp).toISOString()
}
export const resolveArchiveScope = (options: ScopeOptions, now: Date): ArchiveScope => {
  const today = dayjs(now)
  const scope = {
    listId: options.listId === undefined ? '2019028800869413128' : options.listId,
    from: options.from !== undefined ? date(options.from) : date(today.subtract(1, 'year').format('YYYY-MM-DD')),
    until: options.until !== undefined ? date(options.until) : now.toISOString()
  }
  if (!/^\d+$/.test(scope.listId)) throw new ArchiveFailure('invalid_params')
  if (scope.from >= scope.until || scope.until > now.toISOString()) throw new ArchiveFailure('invalid_params')
  return scope
}
export const archiveQueryWindow = (scope: ArchiveScope) => ({
  since: dayjs(scope.from).startOf('day').subtract(1, 'day'),
  until: dayjs(scope.until).subtract(1, 'millisecond').startOf('day').add(1, 'day')
})
// scope.json はこの結果の文字列一致で照合するので、キーの順番を変えないこと。
export const scopeRecord = (scope: ArchiveScope, seed?: SeedDescriptor, source: ArchiveSource = 'search') => {
  if (source === 'list')
    return {
      schema: 3,
      queryVersion: 1,
      queryMode: 'list_timeline',
      endpoint: LIST_TIMELINE_ENDPOINT,
      count: 20,
      exhaustionPolicy: { version: 1, terminal: 'explicit_bottom_or_no_next_cursor' },
      ...scope,
      query: `list:${scope.listId}`
    }
  const window = archiveQueryWindow(scope)
  return {
    schema: 3,
    queryVersion: 1,
    queryMode: 'single_range',
    product: 'Latest',
    count: 20,
    exhaustionPolicy,
    ...scope,
    ...(seed ? { seed } : {}),
    query: `list:${scope.listId} since:${window.since.format('YYYY-MM-DD')} until:${window.until.add(1, 'day').format('YYYY-MM-DD')}`
  }
}
export const readArchiveScope = async (out: string, expectedSource?: ArchiveSource): Promise<ArchiveScope> => {
  const contents = await readFile(join(out, 'scope.json'), 'utf8').catch(() => {
    throw new ArchiveFailure('missing_journal')
  })
  try {
    const stored = asJsonObject(JSON.parse(contents))
    if (
      expectedSource &&
      (stored.queryMode !== (expectedSource === 'list' ? 'list_timeline' : 'single_range') ||
        (expectedSource === 'list' && stored.endpoint !== LIST_TIMELINE_ENDPOINT))
    )
      throw new ArchiveFailure('scope_mismatch')
    return { listId: asString(stored.listId), from: asString(stored.from), until: asString(stored.until) }
  } catch (error) {
    if (error instanceof ArchiveFailure) throw error
    throw new ArchiveFailure('corrupt_journal')
  }
}

// 実行回数と待ち時間の既定値を補い、範囲外の指定はここで止める。
export const resolveRunLimits = (options: {
  source: ArchiveSource
  allHistory: boolean
  verifyJournal?: boolean
  resume?: boolean
  seedFrom?: string
  maxPages?: number
  maxRequests?: number
  delayMs?: number
  retryDelayMs?: number
  maxRetryDelayMs?: number
}) => {
  const { source, allHistory } = options
  if ((allHistory || options.verifyJournal) && source !== 'list') throw new ArchiveFailure('invalid_params')
  const {
    maxPages = 1000,
    maxRequests = 1000,
    delayMs = source === 'list' ? 2000 : 1500,
    retryDelayMs = 5000,
    maxRetryDelayMs = 60000
  } = options
  for (const value of [maxPages, maxRequests])
    if (!Number.isSafeInteger(value) || value < 1) throw new ArchiveFailure('invalid_params')
  if (
    !Number.isSafeInteger(delayMs) ||
    delayMs < 0 ||
    delayMs > 2147483647 ||
    (options.resume && options.seedFrom) ||
    (source === 'list' && options.seedFrom)
  )
    throw new ArchiveFailure('invalid_params')
  if (
    source === 'list' &&
    (![retryDelayMs, maxRetryDelayMs].every(
      (value) => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647
    ) ||
      maxRetryDelayMs < retryDelayMs)
  )
    throw new ArchiveFailure('invalid_params')
  return { maxPages, maxRequests, delayMs, retryDelayMs, maxRetryDelayMs }
}

// scope.json の文字列一致が最終判定なので、ここでは形が合うものだけを seed として扱う。
const isSeedDescriptor = (value: unknown): value is SeedDescriptor =>
  !!value && typeof value === 'object' && 'version' in value && 'pages' in value && 'files' in value

// 再開時は保存済みの scope.json を照合し、新規時は（必要なら seed を取り込んで）書き出す。
export const prepareArchiveScope = async (options: {
  out: string
  scope: ArchiveScope
  source: ArchiveSource
  resume?: boolean
  seedFrom?: string
}): Promise<SeedDescriptor | undefined> => {
  const { out, scope, source } = options
  if (!options.resume) {
    if ((await readdir(out)).some((name) => name !== '.lock')) throw new ArchiveFailure('output_exists')
    const prepared = options.seedFrom ? await prepareSeedSnapshot(options.seedFrom, out, scope) : undefined
    await writeAtomicArchive(join(out, 'scope.json'), JSON.stringify(scopeRecord(scope, prepared, source)))
    return prepared
  }
  const persisted = await readFile(join(out, 'scope.json'), 'utf8').catch(() => {
    throw new ArchiveFailure('missing_journal')
  })
  const readStoredSeed = () => {
    try {
      return asJsonObject(JSON.parse(persisted)).seed
    } catch {
      throw new ArchiveFailure('corrupt_journal')
    }
  }
  const stored = readStoredSeed()
  const seed = isSeedDescriptor(stored) ? stored : undefined
  if (persisted !== JSON.stringify(scopeRecord(scope, seed, source))) throw new ArchiveFailure('scope_mismatch')
  if (seed) await verifySeedSnapshot(join(out, 'seed'), seed, scope)
  return seed
}
