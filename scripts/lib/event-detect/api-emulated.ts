import { normalizeText } from '@biccame/shared/event-detect/filter'
import { dayjs } from '../timeline/utils/dayjs'
import {
  type Analysis,
  coverageGaps,
  type EmulatedFile,
  emulatedYearOf,
  isEmulatedEnded,
  type PostRow
} from './analysis'
import { eventTitleOf } from './api-views'
import type { GapEventsFile } from './gap-events'
import {
  type EmulatedDetailResponse,
  type EmulatedEventRow,
  type EmulatedQuery,
  type EmulatedResponse,
  type EmulatedVerify,
  GAP_STATUSES,
  type GapEvent,
  type GapStatus,
  type GapsResponse,
  type PostView
} from './schema'

// ビューワ API のうち、登録漏れ候補（gap-events.json）と LLM イベント（emulate の結果）の応答の組み立て。

type ViewPost = (row: PostRow) => PostView

/** イベントの言及を、投稿ごとに 1 件へまとめたもの。V は再確認の結果の型 */
type EventMention<V> = {
  row: PostRow
  /** 同じ投稿が複数の状態で載っていれば、最も進んだ状態 */
  status: GapStatus
  /** その投稿が載っている状態の全部 */
  seen: Set<GapStatus>
  /** 再確認の結果と、それを持つ言及の index（最小のもの） */
  verify?: { index: number; record: V }
}

type EmulatedMention = EventMention<EmulatedVerify>

/** LLM イベント 1 件。一覧の行と、並べ替え・検索に使う値、まとめた言及を持つ */
export type EmulatedItem = {
  row: EmulatedEventRow
  /** normalizeText 済みの配布物名。検索に使う */
  normalizedItem: string
  /** 最初・最後の言及の投稿時刻（epoch ミリ秒）。並べ替えに使う */
  firstSeen: number
  lastSeen: number
  /** 今の分析にある投稿だけ。古い順 */
  mentions: EmulatedMention[]
}

/** LLM イベントの行と、どの analysis から作ったか */
export type EmulatedCache = { analysis: Analysis; items: EmulatedItem[]; byId: Map<string, EmulatedItem> }

/**
 * イベント 1 件の言及を今の分析にある投稿に結びつけ、投稿ごとに 1 件へまとめる。古い順。
 * 同じ投稿は 1 件にし、状態は最も進んだものにする。分析に無い投稿の言及は飛ばす。
 * 再確認の結果は、その投稿の言及のうち index が最小で再確認をしたものを使う。
 */
const mergeEventMentions = <V>(
  posts: readonly { postId: string; status: GapStatus; index: number; verify?: V }[],
  rowById: ReadonlyMap<string, PostRow>
): EventMention<V>[] => {
  const merged = new Map<string, EventMention<V>>()
  for (const entry of posts) {
    const row = rowById.get(entry.postId)
    if (!row) continue
    const found = merged.get(entry.postId)
    const mention: EventMention<V> = found ? found : { row, status: entry.status, seen: new Set() }
    if (!found) merged.set(entry.postId, mention)
    mention.seen.add(entry.status)
    if (GAP_STATUSES.indexOf(entry.status) > GAP_STATUSES.indexOf(mention.status)) mention.status = entry.status
    if (entry.verify && (!mention.verify || entry.index < mention.verify.index))
      mention.verify = { index: entry.index, record: entry.verify }
  }
  return [...merged.values()].sort((a, b) => a.row.time - b.row.time)
}

/** gaps コマンドがまとめたイベントを、今の分析にある投稿に結びつける */
const buildGapEvent = (event: GapEventsFile['events'][number], analysis: Analysis, view: ViewPost): GapEvent[] => {
  const mentions = mergeEventMentions(event.posts, analysis.rowById)
  if (mentions.length === 0) return []
  // 状態ごとの言及は、同じ投稿が同じ状態で複数載っていても 1
  const statusCounts = { announce: 0, start: 0, ongoing: 0, end: 0 }
  for (const { seen } of mentions) for (const status of seen) statusCounts[status] += 1
  return [
    {
      id: event.id,
      store: event.store,
      item: event.item,
      category: event.category,
      conditions: event.conditions,
      status: event.status,
      ...(event.startDate ? { startDate: event.startDate } : {}),
      ...(event.endDate ? { endDate: event.endDate } : {}),
      ...(event.quantity ? { quantity: event.quantity } : {}),
      ...(event.endedAt ? { endedAt: event.endedAt } : {}),
      startUnknown: event.startUnknown,
      firstSeen: dayjs(event.firstSeen).toISOString(),
      lastSeen: dayjs(event.lastSeen).toISOString(),
      mentions: mentions.length,
      statusCounts,
      posts: mentions.map(({ row, status, verify }) => ({
        status,
        post: view(row),
        ...(verify ? { verify: verify.record } : {})
      }))
    }
  ]
}

/**
 * 登録漏れ候補。gaps コマンドの結果が無ければ、今の候補がすべて未集約（pending）になる。
 */
export const buildGapsResponse = (
  file: GapEventsFile | undefined,
  analysis: Analysis,
  view: ViewPost
): GapsResponse => {
  const processed = new Set(file ? file.processed : [])
  const mentioned = new Set((file ? file.events : []).flatMap((event) => event.posts.map((entry) => entry.postId)))
  return {
    generatedAt: file ? file.generatedAt : null,
    verify: file ? file.verify : null,
    events: (file ? file.events : [])
      .flatMap((event) => buildGapEvent(event, analysis, view))
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)),
    ignored: [...processed].filter((id) => !mentioned.has(id)).length,
    pending: coverageGaps(analysis)
      .flatMap((gap) => gap.posts)
      .filter((row) => !processed.has(row.post.id))
      .sort((a, b) => a.time - b.time)
      .map(view)
  }
}

/** 言及の投稿のうち、D1 の参考 URL になっているものが指す D1 イベント。重複を除き、言及の古い順 */
const d1Of = (mentions: readonly EmulatedMention[], analysis: Analysis): EmulatedEventRow['d1'] => {
  const found = new Map<string, EmulatedEventRow['d1'][number]>()
  for (const { row } of mentions)
    for (const ref of row.gold)
      if (!found.has(ref.eventId))
        found.set(ref.eventId, { eventId: ref.eventId, title: eventTitleOf(analysis, ref.eventId) })
  return [...found.values()]
}

/** LLM イベントの行。全件の言及を引くので、呼び出し側（api.ts）が分析ごとに 1 回だけ作って使い回す */
export const buildEmulatedCache = (emulated: EmulatedFile | undefined, analysis: Analysis): EmulatedCache => {
  const yearOf = emulatedYearOf()
  const items = (emulated ? emulated.events : []).map((record): EmulatedItem => {
    const mentions = mergeEventMentions(record.posts, analysis.rowById)
    return {
      row: {
        id: record.id,
        store: record.store,
        item: record.item,
        category: record.category,
        status: record.status,
        ...(record.startDate ? { startDate: record.startDate } : {}),
        ...(record.endDate ? { endDate: record.endDate } : {}),
        ...(record.endedAt ? { endedAt: record.endedAt } : {}),
        ...(record.quantity ? { quantity: record.quantity } : {}),
        startUnknown: record.startUnknown,
        conditions: record.conditions,
        firstSeen: dayjs(record.firstSeen).toISOString(),
        lastSeen: dayjs(record.lastSeen).toISOString(),
        year: yearOf(record),
        mentions: mentions.length,
        ended: isEmulatedEnded(record),
        d1: d1Of(mentions, analysis)
      },
      normalizedItem: normalizeText(record.item),
      firstSeen: record.firstSeen,
      lastSeen: record.lastSeen,
      mentions
    }
  })
  return { analysis, items, byId: new Map(items.map((item) => [item.row.id, item])) }
}

/** 文字列を順序だけで比べる（ロケールに依らない） */
const compareText = (a: string, b: string): number => {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** 値ごとの件数。出現順に並ぶ */
const tally = <K>(keys: Iterable<K>): Map<K, number> => {
  const counts = new Map<K, number>()
  for (const key of keys) {
    const current = counts.get(key)
    counts.set(key, current === undefined ? 1 : current + 1)
  }
  return counts
}

/** LLM イベント一覧の向きの既定。店舗は昇順、ほかは降順（新しい順・多い順） */
const defaultEmulatedOrder = (sort: EmulatedQuery['sort']): 'asc' | 'desc' => (sort === 'store' ? 'asc' : 'desc')

/** 昇順での比較。同値は 0 */
const compareEmulated = (sort: EmulatedQuery['sort'], a: EmulatedItem, b: EmulatedItem): number => {
  switch (sort) {
    case 'firstSeen':
      return a.firstSeen - b.firstSeen
    case 'lastSeen':
      return a.lastSeen - b.lastSeen
    case 'mentions':
      return a.row.mentions - b.row.mentions
    case 'store':
      return compareText(a.row.store, b.row.store)
  }
}

/** 条件に合う LLM イベントの一覧。facets は絞り込む前の全件で数える */
export const listEmulatedEvents = (
  query: EmulatedQuery,
  items: readonly EmulatedItem[],
  emulatedAt: string | null
): EmulatedResponse => {
  const needle = query.q ? normalizeText(query.q) : undefined
  const filtered = items
    .filter(({ row }) => query.year === undefined || row.year === query.year)
    .filter(({ row }) => query.store === undefined || row.store === query.store)
    .filter(({ row }) => query.status === undefined || row.status === query.status)
    .filter(({ row }) => query.ended === undefined || row.ended === (query.ended === '1'))
    .filter(({ row }) => query.d1 === undefined || row.d1.length > 0 === (query.d1 === 'matched'))
    .filter(({ normalizedItem }) => !needle || normalizedItem.includes(needle))
  const sign = (query.order === undefined ? defaultEmulatedOrder(query.sort) : query.order) === 'asc' ? 1 : -1
  // 並べ替えの列が同じなら、最初の言及が新しい順、さらに同じなら ID の順にして、並びを安定させる
  filtered.sort((a, b) => {
    const primary = compareEmulated(query.sort, a, b) * sign
    if (primary !== 0) return primary
    const byFirstSeen = b.firstSeen - a.firstSeen
    return byFirstSeen !== 0 ? byFirstSeen : compareText(a.row.id, b.row.id)
  })
  return {
    total: filtered.length,
    events: filtered.slice(query.offset, query.offset + query.limit).map(({ row }) => row),
    facets: {
      years: [...tally(items.map(({ row }) => row.year))]
        .map(([year, count]) => ({ year, count }))
        .sort((a, b) => b.year - a.year),
      stores: [...tally(items.map(({ row }) => row.store))]
        .map(([store, count]) => ({ store, count }))
        .sort((a, b) => b.count - a.count || compareText(a.store, b.store))
    },
    emulatedAt
  }
}

/** LLM イベント 1 件の詳細。言及の投稿を古い順に並べる */
export const buildEmulatedDetail = (item: EmulatedItem, view: ViewPost): EmulatedDetailResponse => {
  return {
    event: item.row,
    posts: item.mentions.map(({ row, status, verify }) => ({
      status,
      ...(verify ? { verify: verify.record } : {}),
      post: view(row)
    }))
  }
}
