import {
  buildRescueTerms,
  classifyPost,
  type DropReason,
  dedupKey,
  type ExcludeHit,
  type KeywordHit,
  matchExcludes,
  matchKeywords,
  normalizeText
} from '@biccame/shared/event-detect/filter'
import type { DetectPost } from '@biccame/shared/event-detect/post'
import { buildGoldIndex, type GoldEvent, type GoldRef } from './gold'

// 投稿・正解イベント・店舗アカウントから、ビューワとレポートが使う判定結果を組み立てる。

export type StoreAccount = { storeId: string; name: string; screenName: string }

export type PostRow = {
  post: DetectPost
  /** 投稿日時（epoch ミリ秒） */
  time: number
  /** normalizeText 済みの本文。検索とキーワード集計で使い回す */
  normalized: string
  /** 無効化を無視して当たる語。キーワードの寄与を測るのに使う */
  allKeywords: Set<string>
  /** 無効化を無視して当たる除外語 */
  allExcludes: Set<string>
  reason: DropReason | undefined
  hits: KeywordHit[]
  excludeHits: ExcludeHit[]
  rescueHits: string[]
  /** キーワードを通過した時点の強シグナル。除外語で落ちた投稿でも true になりうる */
  strong: boolean
  gold: GoldRef[]
  /** 同じ文面の投稿群。代表 ID と件数 */
  cluster: { id: string; size: number }
  /** 投稿日時が開催期間（前後の猶予込み）に入る、その店舗の D1 イベント */
  nearbyEvents: string[]
}

export type Analysis = {
  rows: PostRow[]
  rowById: Map<string, PostRow>
  events: GoldEvent[]
  eventById: Map<string, GoldEvent>
  /** 店舗キー → その店舗のイベントを投稿するアカウント（小文字） */
  storeAccounts: Map<string, Set<string>>
  /** アカウント（小文字） → 担当店舗キー */
  accountStores: Map<string, Set<string>>
  goldIndex: Map<string, GoldRef[]>
  /** アカウント（小文字） → 通過した投稿 */
  passedByAccount: Map<string, PostRow[]>
  disabled: Set<string>
  disabledExcludes: Set<string>
  /** 救済語の一覧（buildRescueTerms の結果）。救済語ごとの寄与を測るのに使う */
  rescueTerms: string[]
}

/** キーごとの配列に値を足す */
export const pushToMap = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** キーの値を配列で返す。キーが無ければ空 */
export const valuesOf = <K, V>(map: Map<K, Iterable<V>>, key: K): V[] => {
  const value = map.get(key)
  return value ? [...value] : []
}

export const DAY_MS = 86_400_000
// 告知は開始の 1〜1.5 か月前に出ることがあり、終了報告は終了予定日の数日後になることがある。
const ANNOUNCE_LEAD = 45 * DAY_MS
const END_GRACE = 7 * DAY_MS
// 終了日の無いイベント（通年名刺・無くなり次第終了のアクキー等）は数か月配り続けることがある。
// 熊本の夏名刺は開始から 99 日後に配布終了の報告があった。
const OPEN_ENDED = 120 * DAY_MS

export const eventWindow = (event: GoldEvent): { from: number; until: number } => {
  const start = Date.parse(event.startDate)
  const ends = [event.endDate, event.endedAt].filter((value): value is string => value !== undefined).map(Date.parse)
  const until = ends.length === 0 ? start + OPEN_ENDED : Math.max(start, ...ends) + END_GRACE
  return { from: start - ANNOUNCE_LEAD, until }
}

/**
 * 店舗とアカウントの対応。characters.json の店舗アカウントに加え、正解データで
 * 他店舗のイベントに使われたアカウントも含める（京王調布店がせいせきたんを告知する等）。
 */
export const buildAccountMaps = (
  accounts: readonly StoreAccount[],
  goldIndex: Map<string, GoldRef[]>,
  events: readonly GoldEvent[]
) => {
  const eventById = new Map(events.map((event) => [event.uuid, event]))
  const accountStores = new Map<string, Set<string>>()
  const add = (account: string, store: string) => {
    const key = account.toLowerCase()
    const stores = accountStores.get(key)
    if (stores) stores.add(store)
    else accountStores.set(key, new Set([store]))
  }
  for (const account of accounts) add(account.screenName, account.storeId)
  for (const refs of goldIndex.values()) {
    for (const ref of refs) {
      const event = eventById.get(ref.eventId)
      if (event) for (const store of event.stores) add(ref.screenName, store)
    }
  }
  const storeAccounts = new Map<string, Set<string>>()
  for (const [account, stores] of accountStores) {
    for (const store of stores) {
      const set = storeAccounts.get(store)
      if (set) set.add(account)
      else storeAccounts.set(store, new Set([account]))
    }
  }
  return { accountStores, storeAccounts }
}

export const analyze = (input: {
  posts: readonly DetectPost[]
  events: readonly GoldEvent[]
  accounts: readonly StoreAccount[]
  /** 救済語に使うキャラクター名（characters.json の character.name） */
  characterNames: readonly string[]
  disabled?: Iterable<string>
  disabledExcludes?: Iterable<string>
}): Analysis => {
  const disabled = new Set(input.disabled)
  const disabledExcludes = new Set(input.disabledExcludes)
  const rescueTerms = buildRescueTerms(input.characterNames)
  const events = [...input.events]
  const eventById = new Map(events.map((event) => [event.uuid, event]))
  const goldIndex = buildGoldIndex(events)
  const { accountStores, storeAccounts } = buildAccountMaps(input.accounts, goldIndex, events)
  const storeAccountSet = new Set(input.accounts.map((account) => account.screenName.toLowerCase()))

  // 店舗ごとのイベント期間。投稿ごとに全イベントを舐めないよう先に引いておく。
  const windowsByStore = new Map<string, { id: string; from: number; until: number }[]>()
  for (const event of events) {
    const window = eventWindow(event)
    for (const store of event.stores) pushToMap(windowsByStore, store, { id: event.uuid, ...window })
  }

  const clusters = new Map<string, string[]>()
  const rows: PostRow[] = input.posts.map((post) => {
    const verdict = classifyPost(post, { storeAccounts: storeAccountSet, rescueTerms, disabled, disabledExcludes })
    const time = Date.parse(post.createdAt)
    const nearbyEvents = valuesOf(accountStores, post.screenName.toLowerCase()).flatMap((store) =>
      valuesOf(windowsByStore, store)
        .filter((window) => window.from <= time && time <= window.until)
        .map((window) => window.id)
    )
    pushToMap(clusters, dedupKey(post.text), post.id)
    const gold = goldIndex.get(post.id)
    const normalized = normalizeText(post.text)
    return {
      post,
      time,
      normalized,
      allKeywords: new Set(matchKeywords(normalized).map((hit) => hit.keyword)),
      allExcludes: new Set(matchExcludes(normalized).map((hit) => hit.keyword)),
      ...verdict,
      gold: gold ? gold : [],
      cluster: { id: post.id, size: 1 },
      nearbyEvents: [...new Set(nearbyEvents)]
    }
  })
  const rowById = new Map(rows.map((row) => [row.post.id, row]))
  for (const members of clusters.values()) {
    for (const id of members) {
      const row = rowById.get(id)
      if (row) row.cluster = { id: members[0], size: members.length }
    }
  }
  const passedByAccount = new Map<string, PostRow[]>()
  for (const row of rows)
    if (row.reason === undefined) pushToMap(passedByAccount, row.post.screenName.toLowerCase(), row)
  return {
    rows,
    rowById,
    events,
    eventById,
    storeAccounts,
    accountStores,
    goldIndex,
    passedByAccount,
    disabled,
    disabledExcludes,
    rescueTerms
  }
}
