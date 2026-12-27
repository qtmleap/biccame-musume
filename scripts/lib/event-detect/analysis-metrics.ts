import {
  EXCLUDE_KEYWORDS,
  type ExcludeHit,
  KEYWORDS,
  type KeywordHit,
  RESCUE_KEYWORDS
} from '@biccame/shared/event-detect/filter'
import { type Analysis, eventWindow, type PostRow, pushToMap, valuesOf } from './analysis-core'
import { type GoldEvent, parseStatusUrl, type ReferenceType } from './gold'

// 語ごとの寄与・登録漏れ候補・イベントごとの関連投稿の集計。

export type KeywordStat = {
  keyword: string
  group: KeywordHit['group']
  disabled: boolean
  posts: number
  gold: number
  /** この語でしか拾えていない件数（他の語を全部残したまま、この語だけ外すと落ちる件数） */
  onlyPosts: number
  onlyGold: number
}

/** 構造（RT・他者宛てリプライ・店舗外）で落ちていない投稿 */
const structurallyPassed = (row: PostRow) =>
  row.reason === undefined || row.reason === 'no_keyword' || row.reason === 'excluded_keyword'

/**
 * キーワードごとの寄与。構造で落ちた投稿は数えない。
 */
export const keywordStats = (analysis: Analysis): KeywordStat[] => {
  const candidates = analysis.rows.filter(structurallyPassed)
  return KEYWORDS.map(({ keyword, group }) => {
    const matched = candidates.filter((row) => row.allKeywords.has(keyword))
    const only = matched.filter((row) =>
      [...row.allKeywords].every((other) => other === keyword || analysis.disabled.has(other))
    )
    return {
      keyword,
      group,
      disabled: analysis.disabled.has(keyword),
      posts: matched.length,
      gold: matched.filter((row) => row.gold.length > 0).length,
      onlyPosts: only.length,
      onlyGold: only.filter((row) => row.gold.length > 0).length
    }
  })
}

export type ExcludeStat = {
  keyword: string
  group: ExcludeHit['group']
  disabled: boolean
  /** キーワードを通過し、この語を含み、救済語を含まない投稿（＝この語で除外されうる） */
  posts: number
  /** この語を含む正解。救済語で守られたものも含む */
  gold: number
  /** この語を含むが救済語で残った正解 */
  rescuedGold: number
  /** 他の除外語を含まず、この語だけで除外されている投稿（外すと通過に戻る） */
  onlyPosts: number
  /** posts のうち正解（救済語なしで落ちる正解。0 であるべき） */
  droppedGold: number
}

/**
 * 除外語ごとの寄与。キーワードを通過した投稿（通過・除外語で除外）だけを数える。
 */
export const excludeStats = (analysis: Analysis): ExcludeStat[] => {
  const candidates = analysis.rows.filter((row) => row.reason === undefined || row.reason === 'excluded_keyword')
  return EXCLUDE_KEYWORDS.map(({ keyword, group }) => {
    const matched = candidates.filter((row) => row.allExcludes.has(keyword))
    const unrescued = matched.filter((row) => row.rescueHits.length === 0)
    const only = unrescued.filter((row) =>
      [...row.allExcludes].every((other) => other === keyword || analysis.disabledExcludes.has(other))
    )
    return {
      keyword,
      group,
      disabled: analysis.disabledExcludes.has(keyword),
      posts: unrescued.length,
      gold: matched.filter((row) => row.gold.length > 0).length,
      rescuedGold: matched.filter((row) => row.gold.length > 0 && row.rescueHits.length > 0).length,
      onlyPosts: only.length,
      droppedGold: unrescued.filter((row) => row.gold.length > 0).length
    }
  })
}

export type RescueStat = {
  keyword: string
  /** RESCUE_KEYWORDS の固定の語なら keyword、キャラクター名（○○たん）由来なら character */
  kind: 'keyword' | 'character'
  /** 通過した投稿のうち、除外語に当たり、この語を含む件数（この語が守っている投稿） */
  posts: number
  /** posts のうち、当たった救済語がこの語だけの件数（この語が無ければ除外される） */
  onlyPosts: number
  /** posts のうち正解 */
  gold: number
}

/**
 * 救済語ごとの寄与。通過した投稿のうち除外語に当たったものだけを数える（救済語が無ければ
 * 除外されていたはずの投稿）。除外語の無効化は excludeHits に反映済みなので、そのまま追従する。
 * 並びは救済した投稿の降順、同数は語の昇順。
 */
export const rescueStats = (analysis: Analysis): RescueStat[] => {
  const fixed = new Set<string>(RESCUE_KEYWORDS)
  const stats = new Map<string, RescueStat>(
    analysis.rescueTerms.map((keyword) => [
      keyword,
      { keyword, kind: fixed.has(keyword) ? 'keyword' : 'character', posts: 0, onlyPosts: 0, gold: 0 }
    ])
  )
  for (const row of analysis.rows) {
    if (row.reason !== undefined || row.excludeHits.length === 0) continue
    for (const term of row.rescueHits) {
      const stat = stats.get(term)
      if (!stat) continue
      stat.posts += 1
      if (row.rescueHits.length === 1) stat.onlyPosts += 1
      if (row.gold.length > 0) stat.gold += 1
    }
  }
  return [...stats.values()].sort((a, b) => {
    const diff = b.posts - a.posts
    if (diff !== 0) return diff
    return a.keyword < b.keyword ? -1 : 1
  })
}

export type CoverageGap = {
  account: string
  stores: string[]
  posts: PostRow[]
}

/**
 * 登録漏れ候補。強シグナルの投稿のうち、その店舗の D1 イベント期間のどれにも入らないもの。
 * 文面が同じ投稿はまとめ、アカウントごとに返す。
 */
export const coverageGaps = (analysis: Analysis): CoverageGap[] => {
  const byAccount = new Map<string, PostRow[]>()
  for (const row of analysis.rows) {
    if (row.reason !== undefined || !row.strong || row.gold.length > 0 || row.nearbyEvents.length > 0) continue
    if (row.cluster.id !== row.post.id && analysis.rowById.get(row.cluster.id)?.strong) continue
    pushToMap(byAccount, row.post.screenName.toLowerCase(), row)
  }
  return [...byAccount.entries()]
    .map(([account, posts]) => ({
      account,
      stores: valuesOf(analysis.accountStores, account),
      posts: posts.sort((a, b) => a.post.createdAt.localeCompare(b.post.createdAt))
    }))
    .sort((a, b) => b.posts.length - a.posts.length)
}

/**
 * イベントに関係しそうな投稿。担当アカウントの、期間内の通過投稿と正例投稿。
 */
export const relatedPosts = (analysis: Analysis, eventId: string): PostRow[] => {
  const event = analysis.eventById.get(eventId)
  if (!event) return []
  const accounts = new Set(event.stores.flatMap((store) => valuesOf(analysis.storeAccounts, store)))
  const window = eventWindow(event)
  const inWindow = [...accounts].flatMap((account) =>
    valuesOf(analysis.passedByAccount, account).filter((row) => window.from <= row.time && row.time <= window.until)
  )
  const gold = event.referenceUrls.flatMap((reference) => {
    const status = parseStatusUrl(reference.url)
    const row = status ? analysis.rowById.get(status.id) : undefined
    return row ? [row] : []
  })
  return [...new Map([...inWindow, ...gold].map((row) => [row.post.id, row])).values()].sort((a, b) => a.time - b.time)
}

/**
 * 配布終了の報告らしい投稿。終了語と景品名が両方ある。
 */
export const isEndReport = (row: PostRow): boolean =>
  row.hits.some((hit) => hit.group === 'end') && row.hits.some((hit) => hit.group === 'item')

export type EventSummary = {
  event: GoldEvent
  refs: Record<ReferenceType, number>
  /** アーカイブに含まれる正例投稿の数 */
  archived: number
  related: number
  /** 期間内に終了語を含む投稿があるのに、終了の参考 URL も実終了日時も無い */
  endCandidate: boolean
}

export const eventSummaries = (analysis: Analysis): EventSummary[] =>
  analysis.events.map((event) => {
    const refs = { announce: 0, start: 0, end: 0 }
    for (const reference of event.referenceUrls) refs[reference.type] += 1
    const related = relatedPosts(analysis, event.uuid)
    const archived = related.filter((row) => row.gold.some((ref) => ref.eventId === event.uuid)).length
    const endCandidate =
      refs.end === 0 &&
      event.endedAt === undefined &&
      related.some((row) => isEndReport(row) && row.gold.length === 0 && row.time >= Date.parse(event.startDate))
    return { event, refs, archived, related: related.length, endCandidate }
  })
