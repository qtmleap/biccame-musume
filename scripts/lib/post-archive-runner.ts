import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Dayjs } from 'dayjs'
import type { ListArchiveIndex } from './post-archive-index'
import {
  classifyArchiveRequestError,
  materializePostsJsonl,
  writeArchiveCheckpointAndManifest
} from './post-archive-materialize'
import { createArchivePages } from './post-archive-pages'
import { archiveQueryWindow, prepareArchiveScope, resolveRunLimits, scopeRecord } from './post-archive-scope'
import { assertSeedPathsDisjoint } from './post-archive-seed'
import {
  type ArchiveEnvelope,
  ArchiveFailure,
  type ArchiveProgress,
  type ArchiveResult,
  type ArchiveRetry,
  type ArchiveScope,
  type ArchiveSource,
  asJsonObject,
  hashJson,
  writeAtomicArchive
} from './post-archive-types'
import { dayjs } from './timeline/utils/dayjs'

type RequestState = {
  requests: number
  requestFailure?: { kind: string; status?: number }
  retriesThisRun: number
  consecutiveFailures: number
  backoffMs: number
  pendingRetry?: ArchiveRetry
  lastListDispatchStart?: number
}

const hasErrorCode = (error: unknown, code: string) =>
  !!error && typeof error === 'object' && 'code' in error && error.code === code

export const runArchive = async (options: {
  scope: ArchiveScope
  source?: ArchiveSource
  allHistory?: boolean
  out: string
  seedFrom?: string
  resume?: boolean
  verifyJournal?: boolean
  maxPages?: number
  maxRequests?: number
  delayMs?: number
  retry?: boolean
  retryDelayMs?: number
  maxRetryDelayMs?: number
  sleep?: (milliseconds: number) => Promise<void>
  nowMs?: () => number
  onProgress?: (snapshot: ArchiveProgress) => void | Promise<void>
  search: (params: { cursor?: string; listId: string; since: Dayjs; until: Dayjs }) => Promise<unknown>
}): Promise<ArchiveResult> => {
  const { scope, out, source = 'search', allHistory = false } = options
  const { maxPages, maxRequests, delayMs, retryDelayMs, maxRetryDelayMs } = resolveRunLimits({
    ...options,
    source,
    allHistory
  })
  const {
    nowMs = () => performance.now(),
    sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
  } = options
  const normalization =
    source === 'list'
      ? {
          normalizationMode: allHistory ? ('all_history' as const) : ('date_window' as const),
          captureScope: { ...scope },
          effectiveScope: { from: allHistory ? null : scope.from, until: scope.until }
        }
      : {}
  const retry = source === 'list' && options.retry !== false
  if (options.seedFrom) await assertSeedPathsDisjoint(options.seedFrom, out)
  await mkdir(out, { recursive: true, mode: 0o700 })
  const lock = await open(join(out, '.lock'), 'wx', 0o600).catch(() => {
    throw new ArchiveFailure('locked')
  })
  const held: { index?: ListArchiveIndex } = {}
  try {
    const seed = await prepareArchiveScope({
      out,
      scope,
      source,
      resume: options.resume,
      seedFrom: options.seedFrom
    })
    const record = scopeRecord(scope, seed, source)
    const fingerprint = hashJson(record)
    const query = record.query
    await mkdir(join(out, 'pages'), { recursive: true, mode: 0o700 })
    if (source === 'list' && !seed) {
      const { ListArchiveIndex, archiveIndexKey } = await import('./post-archive-index')
      const context = { fingerprint, source, allHistory, from: scope.from, until: scope.until }
      try {
        held.index = await ListArchiveIndex.open(out, await archiveIndexKey(context, import.meta.url), {
          context: hashJson(context),
          lockHeld: true,
          verifyJournal: options.verifyJournal
        })
      } catch (error) {
        if (hasErrorCode(error, 'index_incompatible')) throw new ArchiveFailure('index_incompatible')
        throw error
      }
    }
    const index = held.index
    const pages = createArchivePages({ scope, source, allHistory, fingerprint, query, index })
    const { state, rows, accounts, applyPage } = pages
    const run: RequestState = { requests: 0, retriesThisRun: 0, consecutiveFailures: 0, backoffMs: retryDelayMs }
    const remainingListInterval = () =>
      run.lastListDispatchStart === undefined ? 0 : Math.max(0, delayMs - (nowMs() - run.lastListDispatchStart))
    const scheduleRetry = (hint?: number) => {
      if (!retry) {
        state.reason = 'request_failed'
        return
      }
      if (run.requests >= maxPages || run.requests >= maxRequests) {
        state.reason = 'budget'
        return
      }
      run.consecutiveFailures++
      run.pendingRetry = {
        attempt: run.consecutiveFailures,
        delayMs: Math.max(
          run.backoffMs,
          hint === undefined ? 0 : hint,
          run.requestFailure?.status === 429 ? 60000 : 0,
          remainingListInterval()
        ),
        kind: run.requestFailure ? run.requestFailure.kind : 'unknown'
      }
      run.backoffMs = Math.min(maxRetryDelayMs, run.backoffMs * 2)
    }
    if (seed)
      for (const file of seed.files.filter((file) => file.name.startsWith('pages/'))) {
        const location = `seed/${file.name}`
        const envelope = JSON.parse(await readFile(join(out, location), 'utf8'))
        pages.addSeedPage(envelope.response, location)
      }
    const previous = await readFile(join(out, 'checkpoint.json'), 'utf8')
      .then((value) => {
        try {
          return asJsonObject(JSON.parse(value))
        } catch {
          return undefined
        }
      })
      .catch(() => undefined)
    const fullJournal = !index || options.verifyJournal || index.state.pages === 0
    const listJournal = async () => {
      if (index && !fullJournal) {
        try {
          return await index.tail()
        } catch (error) {
          if (hasErrorCode(error, 'ENOENT')) throw new ArchiveFailure('missing_journal')
          throw new ArchiveFailure('corrupt_journal')
        }
      }
      const found = (await readdir(join(out, 'pages')))
        .filter((name) => name !== '.DS_Store' && !name.endsWith('.tmp'))
        .sort()
      if (previous && typeof previous.pages === 'number' && previous.pages > found.length)
        throw new ArchiveFailure('missing_journal')
      for (const [pageIndex, name] of found.entries())
        if (name !== `${String(pageIndex + 1).padStart(6, '0')}.json`) throw new ArchiveFailure('corrupt_journal')
      return found
    }
    const names = await listJournal()
    if (index) {
      try {
        if (fullJournal) await index.validate(names)
      } catch (error) {
        if (index.state.pages > names.length || hasErrorCode(error, 'ENOENT'))
          throw new ArchiveFailure('missing_journal')
        throw new ArchiveFailure('corrupt_journal')
      }
      pages.restore(index)
    }
    const emit = (rebuilding = false) => {
      if (!options.onProgress) return
      try {
        const oldest = source === 'list' ? state.topLevelOldestTimestamp : state.minTimestamp
        void Promise.resolve(
          options.onProgress({
            date: oldest ? dayjs(oldest).format('YYYY-MM-DD') : '-',
            pages: state.pages,
            seedPages: seed ? seed.pages : 0,
            posts: rows.size,
            status: state.reason ? state.reason : rebuilding ? 'rebuilding' : run.pendingRetry ? 'retrying' : 'running',
            ...(run.pendingRetry ? { retry: { ...run.pendingRetry } } : {}),
            accounts: accounts()
          })
        ).catch(() => {})
      } catch {
        /* Display-only failure. */
      }
    }
    const replayNames = fullJournal ? names.slice(state.pages) : names
    if (index && replayNames.length) emit(true)
    const readPage = async (name: string) => {
      try {
        const body = await readFile(join(out, 'pages', name), 'utf8')
        const envelope: ArchiveEnvelope = JSON.parse(body)
        return { body, envelope }
      } catch {
        throw new ArchiveFailure('corrupt_journal')
      }
    }
    const rebuild = { lastProgress: 0 }
    for (const name of replayNames) {
      if (state.reason) throw new ArchiveFailure('corrupt_journal')
      const { body, envelope } = await readPage(name)
      await applyPage(envelope, `pages/${name}`, body)
      if (index && performance.now() - rebuild.lastProgress >= 1000) {
        emit(true)
        rebuild.lastProgress = performance.now()
      }
    }
    if (previous && typeof previous.pages === 'number' && previous.pages > state.pages)
      throw new ArchiveFailure('missing_journal')
    const save = async (materialize = false) => {
      if (materialize && index) await index.materialize()
      if (materialize && !index) await materializePostsJsonl({ out, source, locations: pages.locations, rows })
      await writeArchiveCheckpointAndManifest({
        ...state,
        ...pages.seedCounts(),
        out,
        source,
        allHistory,
        record,
        normalization,
        scopeFingerprint: fingerprint,
        complete: pages.exhausted(),
        seedPages: seed ? seed.pages : 0,
        posts: rows.size,
        accounts: accounts(),
        requestsThisRun: run.requests,
        retriesThisRun: run.retriesThisRun,
        pendingRetry: run.pendingRetry,
        requestFailure: run.requestFailure
      })
      emit()
    }
    const waitForTurn = async () => {
      if (run.pendingRetry) {
        await sleep(run.pendingRetry.delayMs)
        run.retriesThisRun++
        run.pendingRetry = undefined
      } else if (source === 'list') {
        const remaining = remainingListInterval()
        if (remaining > 0) await sleep(remaining)
      } else if (run.requests > 0 || state.pages > 0) await sleep(delayMs)
    }
    const requestPage = async () => {
      try {
        if (source === 'list') run.lastListDispatchStart = nowMs()
        const response = await options.search({
          ...archiveQueryWindow(scope),
          listId: scope.listId,
          cursor: state.nextCursor
        })
        return { ok: true as const, response }
      } catch (error) {
        return { ok: false as const, error }
      }
    }
    await save(!index)
    // 1回の反復で1リクエスト。終了理由が出るか予算に達するまで繰り返す（O(1) フレーム）。
    for (;;) {
      if (state.reason || run.requests >= maxPages || run.requests >= maxRequests) break
      emit()
      await waitForTurn()
      run.requests++
      const outcome = await requestPage()
      if (!outcome.ok) {
        const { requestFailure, retryable, retryAfterMs } = classifyArchiveRequestError(outcome.error)
        run.requestFailure = requestFailure
        if (retry && retryable) {
          scheduleRetry(retryAfterMs)
          await save()
          continue
        }
        state.reason = 'request_failed'
        break
      }
      const envelope: ArchiveEnvelope = {
        version: 2,
        scopeFingerprint: fingerprint,
        index: state.pages + 1,
        query,
        requestCursor: state.nextCursor,
        response: outcome.response
      }
      const location = `pages/${String(state.pages + 1).padStart(6, '0')}.json`
      const body = JSON.stringify(envelope)
      await writeAtomicArchive(join(out, location), body, !!index)
      const failure = await applyPage(envelope, location, body)
      if (failure === 'list_dependency' || failure === 'list_over_capacity' || failure === 'list_deadline') {
        run.requestFailure = { kind: failure }
        scheduleRetry()
      } else if (source === 'list') {
        run.requestFailure = undefined
        run.backoffMs = retryDelayMs
        run.consecutiveFailures = 0
      }
      await save()
    }
    const reason = state.reason ? state.reason : 'budget'
    state.reason = reason
    await save(true)
    return {
      ...normalization,
      ...pages.seedCounts(),
      complete: pages.exhausted(),
      reason,
      pages: state.pages,
      posts: rows.size,
      seedPages: seed ? seed.pages : 0,
      terminalReason: state.terminalReason,
      coverageVerified: false,
      queryOldestTimestamp: state.queryOldestTimestamp,
      ...(source === 'list'
        ? { topLevelOldestTimestamp: state.topLevelOldestTimestamp, retriesThisRun: run.retriesThisRun }
        : {}),
      requestFailure: run.requestFailure
    }
  } finally {
    try {
      held.index?.close()
    } finally {
      try {
        await lock.close()
      } finally {
        await rm(join(out, '.lock'))
      }
    }
  }
}
