// 保存済みページを順に畳み込み、行・アカウント集計・終了判定を組み立てる。
import type { ListArchiveIndex, ReplayState } from './post-archive-index'
import { isListDeadlineError, isListEmptyFailure, parseArchivePage } from './post-archive-parser'
import {
  type ArchiveAccount,
  type ArchivedPost,
  type ArchiveEnvelope,
  ArchiveFailure,
  type ArchiveReason,
  type ArchiveScope,
  type ArchiveSource,
  type RowIndex
} from './post-archive-types'

export type ArchivePageState = Omit<ReplayState, 'reason'> & { reason?: ArchiveReason; empty: number }

const isReplayReason = (reason: ArchiveReason): reason is NonNullable<ReplayState['reason']> =>
  reason === 'unsupported_payload' || reason === 'repeated_cursor' || reason === 'list_exhausted'
const earlier = (current: string | undefined, candidate: string) =>
  current && current < candidate ? current : candidate
const later = (current: string | undefined, candidate: string) => (current && current > candidate ? current : candidate)
const accountKey = (post: Pick<RowIndex, 'author'>) =>
  post.author.id ? `id:${post.author.id}` : `handle:${post.author.screenName.toLowerCase()}`

export const createArchivePages = (options: {
  scope: ArchiveScope
  source: ArchiveSource
  allHistory: boolean
  fingerprint: string
  query: string
  index?: ListArchiveIndex
}) => {
  const { scope, source, allHistory, fingerprint, query, index } = options
  const rows = index ? index.rows : new Map<string, RowIndex>()
  const accountCounts = new Map<string, ArchiveAccount>()
  const locations: string[] = []
  const seedIds = new Set<string>()
  const querySeenIds = new Set<string>()
  const seedMatched = new Set<string>()
  const cursors = new Set<string>()
  const state: ArchivePageState = { pages: 0, empty: 0, outsideWindow: 0 }

  const savePost = (post: ArchivedPost, location: string, position: number) => {
    const previous = rows.get(post.id)
    if (previous) {
      const key = accountKey(previous)
      const account = accountCounts.get(key)
      if (account) {
        account.posts--
        if (!account.posts) accountCounts.delete(key)
      }
    }
    rows.set(post.id, {
      id: post.id,
      createdAt: post.createdAt,
      author: { id: post.author.id, screenName: post.author.screenName },
      location,
      position
    })
    index?.setPost(post.id, JSON.stringify(post))
    const key = accountKey(post)
    const account = accountCounts.get(key)
    accountCounts.set(key, {
      key,
      ...(post.author.id ? { authorId: post.author.id } : {}),
      screenName: post.author.screenName.toLowerCase(),
      posts: account ? account.posts + 1 : 1
    })
  }
  const accounts = () =>
    [...accountCounts.values()]
      .map((value) => ({ ...value }))
      .sort((a, b) => b.posts - a.posts || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const inScope = (post: ArchivedPost) => (allHistory || post.createdAt >= scope.from) && post.createdAt < scope.until
  const exhausted = () => state.reason === 'search_exhausted' || state.reason === 'list_exhausted'

  const addSeedPage = (response: unknown, location: string) => {
    locations.push(location)
    for (const [position, post] of parseArchivePage(response).posts.entries())
      if (inScope(post)) {
        seedIds.add(post.id)
        savePost(post, location, position)
      }
  }
  const tryParsePage = (response: unknown) => {
    try {
      return parseArchivePage(response, source)
    } catch {
      return undefined
    }
  }
  const processPage = (envelope: ArchiveEnvelope, location: string) => {
    if (
      envelope?.version !== 2 ||
      envelope.scopeFingerprint !== fingerprint ||
      envelope.index !== state.pages + 1 ||
      envelope.query !== query ||
      envelope.requestCursor !== state.nextCursor
    )
      throw new ArchiveFailure('corrupt_journal')
    state.pages++
    if (!index) locations.push(location)
    const emptyFailure = source === 'list' ? isListEmptyFailure(envelope.response) : undefined
    if (emptyFailure) return emptyFailure
    if (source === 'list' && isListDeadlineError(envelope.response)) return 'list_deadline'
    const parsed = tryParsePage(envelope.response)
    if (!parsed) {
      state.reason = 'unsupported_payload'
      return
    }
    if (parsed.topLevelOldestTimestamp)
      state.topLevelOldestTimestamp = earlier(state.topLevelOldestTimestamp, parsed.topLevelOldestTimestamp)
    const fresh = { ids: 0 }
    for (const [position, post] of parsed.posts.entries()) {
      if (source === 'search' && !querySeenIds.has(post.id)) {
        querySeenIds.add(post.id)
        fresh.ids++
      }
      state.minTimestamp = earlier(state.minTimestamp, post.createdAt)
      state.maxTimestamp = later(state.maxTimestamp, post.createdAt)
      if (inScope(post)) {
        savePost(post, location, position)
        if (seedIds.has(post.id)) seedMatched.add(post.id)
        state.queryOldestTimestamp = earlier(state.queryOldestTimestamp, post.createdAt)
      } else state.outsideWindow++
    }
    state.empty = envelope.requestCursor && parsed.replacementPair ? state.empty + 1 : 0
    if (parsed.nextCursor && (index ? index.hasCursor(parsed.nextCursor) : cursors.has(parsed.nextCursor)))
      state.reason = 'repeated_cursor'
    else if (source === 'search' && parsed.nextCursor && state.pages > 1 && parsed.posts.length > 0 && fresh.ids === 0)
      state.reason = 'non_advancing'
    else if (!parsed.nextCursor || (source === 'search' && state.empty >= 3)) {
      state.terminalReason = parsed.terminated
        ? 'explicit_bottom'
        : parsed.nextCursor
          ? 'confirmed_cursor_only'
          : 'no_next_cursor'
      state.reason = source === 'list' ? 'list_exhausted' : 'search_exhausted'
    }
    if (parsed.nextCursor) {
      if (index) index.addCursor(parsed.nextCursor)
      else cursors.add(parsed.nextCursor)
    }
    state.nextCursor = exhausted() ? undefined : parsed.nextCursor
  }
  const replayState = (): ReplayState => ({
    pages: state.pages,
    nextCursor: state.nextCursor,
    ...(state.reason && isReplayReason(state.reason) ? { reason: state.reason } : {}),
    terminalReason: state.terminalReason,
    minTimestamp: state.minTimestamp,
    maxTimestamp: state.maxTimestamp,
    queryOldestTimestamp: state.queryOldestTimestamp,
    topLevelOldestTimestamp: state.topLevelOldestTimestamp,
    outsideWindow: state.outsideWindow
  })
  // 索引に保存した途中経過から再開する。
  const restore = (from: ListArchiveIndex) => {
    const stored = from.state
    state.pages = stored.pages
    state.nextCursor = stored.nextCursor
    state.reason = stored.reason
    state.terminalReason = stored.terminalReason
    state.minTimestamp = stored.minTimestamp
    state.maxTimestamp = stored.maxTimestamp
    state.queryOldestTimestamp = stored.queryOldestTimestamp
    state.topLevelOldestTimestamp = stored.topLevelOldestTimestamp
    state.outsideWindow = stored.outsideWindow
    for (const account of from.accounts()) accountCounts.set(account.key, account)
  }
  const applyPage = async (envelope: ArchiveEnvelope, location: string, body: string) =>
    index
      ? index.apply(location.slice('pages/'.length), body, () => processPage(envelope, location), replayState, accounts)
      : processPage(envelope, location)

  return {
    state,
    rows,
    locations,
    accounts,
    exhausted,
    addSeedPage,
    applyPage,
    restore,
    seedCounts: () => ({ seedMatchedByQuery: seedMatched.size, seedOnlyPosts: seedIds.size - seedMatched.size })
  }
}
