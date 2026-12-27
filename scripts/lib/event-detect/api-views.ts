import { normalizeText } from '@biccame/shared/event-detect/filter'
import {
  type Analysis,
  type analyze,
  type EmulatedFile,
  type EventSummary,
  excludeStats,
  type Judgements,
  keywordStats,
  type PostRow,
  postStats,
  rescueStats,
  type StoreAccount
} from './analysis'
import { binIndex } from './charts'
import type { GapEventsFile } from './gap-events'
import type { GoldEvent } from './gold'
import type { Labels, PostQuery, PostView, Summary } from './schema'

// ビューワ API の応答の組み立て（投稿・統計・語・D1 イベント）。分析とラベルは引数で受け、状態は api.ts が持つ。

export type ApiContext = {
  posts: Parameters<typeof analyze>[0]['posts']
  events: readonly GoldEvent[]
  accounts: readonly StoreAccount[]
  characterNames: readonly string[]
  source: { archive: string; complete: boolean; pages: number; goldFetchedAt: string }
  labels: Labels
  /** LLM・Clef の判定（ローカルのキャッシュ）。統計の年別に使う。読み込み時点のもので、リクエストでは読み直さない */
  judgements: Judgements
  /** emulate コマンドの結果。実行していなければ undefined。統計の年別・アカウント別に使う。読み込み時点のもので、リクエストでは読み直さない */
  emulated: EmulatedFile | undefined
  saveLabels: (labels: Labels) => Promise<void>
  /** gaps コマンドの結果。実行していなければ undefined。リクエストのたびに呼ぶ */
  readGapEvents: () => Promise<GapEventsFile | undefined>
  now: () => string
}

/** D1 イベントのタイトル。分析に無いイベントは不明とする */
export const eventTitleOf = (analysis: Analysis, eventId: string): string => {
  const event = analysis.eventById.get(eventId)
  return event ? event.title : '(不明なイベント)'
}

/** 投稿 1 件を画面に返す形にする */
export const buildPostView = (
  row: PostRow,
  source: { analysis: Analysis; labels: Labels; judgements: Judgements }
): PostView => {
  // 判定のキャッシュにある確率は、候補でない投稿にも付ける
  const llm = source.judgements.llm.get(row.post.id)
  const clef = source.judgements.clef.get(row.post.id)
  return {
    id: row.post.id,
    createdAt: row.post.createdAt,
    screenName: row.post.screenName,
    kind: row.post.kind,
    text: row.post.kind === 'retweet' && row.post.retweeted?.text ? row.post.retweeted.text : row.post.text,
    url: row.post.url,
    ...(row.post.replyTo ? { replyTo: row.post.replyTo } : {}),
    ...(row.post.quoted ? { quoted: row.post.quoted } : {}),
    media: row.post.media,
    ...(row.reason ? { reason: row.reason } : {}),
    hits: row.hits,
    excludeHits: row.excludeHits,
    rescueHits: row.rescueHits,
    strong: row.strong,
    gold: row.gold.map((ref) => ({
      eventId: ref.eventId,
      type: ref.type,
      title: eventTitleOf(source.analysis, ref.eventId)
    })),
    cluster: row.cluster,
    nearbyEvents: row.nearbyEvents.length,
    ...(source.labels[row.post.id] ? { label: source.labels[row.post.id] } : {}),
    ...(llm === undefined ? {} : { llm }),
    ...(clef === undefined ? {} : { clef })
  }
}

/** 全体の件数・年別・アカウント別の統計 */
export const buildSummary = (context: ApiContext, analysis: Analysis, currentLabels: Labels): Summary => {
  // 投稿の最古・最新（range）は、postStats が全行の走査で選んだもの。投稿が 0 件なら null
  const {
    years,
    accounts: accountStats,
    range
  } = postStats(analysis, context.accounts, context.judgements, context.emulated ? context.emulated.events : [])
  const labels = Object.values(currentLabels)
  const sum = (pick: (year: (typeof years)[number]) => number) => years.reduce((total, year) => total + pick(year), 0)
  return {
    source: {
      archive: context.source.archive,
      posts: analysis.rows.length,
      oldest: range.oldest,
      newest: range.newest,
      complete: context.source.complete,
      pages: context.source.pages,
      goldFetchedAt: context.source.goldFetchedAt,
      events: analysis.events.length,
      emulatedAt: context.emulated ? context.emulated.emulatedAt : null
    },
    totals: {
      posts: sum((year) => year.posts),
      candidates: sum((year) => year.candidates),
      goldPosts: sum((year) => year.goldPosts),
      events: analysis.events.length,
      llm: sum((year) => year.llm),
      llmJudged: sum((year) => year.llmJudged),
      clef: sum((year) => year.clef),
      clefJudged: sum((year) => year.clefJudged),
      emulated: sum((year) => year.emulated),
      emulatedEnded: sum((year) => year.emulatedEnded),
      accounts: accountStats.length,
      storeAccounts: accountStats.filter((account) => account.store !== null).length
    },
    years,
    accounts: accountStats,
    labels: {
      total: labels.length,
      event: labels.filter((label) => label.verdict === 'event').length,
      notEvent: labels.filter((label) => label.verdict === 'not_event').length,
      unsure: labels.filter((label) => label.verdict === 'unsure').length
    }
  }
}

/** アカウントごとの件数。通過の多い順 */
export const buildAccounts = (analysis: Analysis) => {
  const byAccount = new Map<string, { screenName: string; total: number; passed: number; gold: number }>()
  for (const row of analysis.rows) {
    const key = row.post.screenName.toLowerCase()
    const entry = byAccount.get(key)
    const current = entry ? entry : { screenName: row.post.screenName, total: 0, passed: 0, gold: 0 }
    current.total += 1
    if (row.reason === undefined) current.passed += 1
    if (row.gold.length > 0) current.gold += 1
    byAccount.set(key, current)
  }
  return [...byAccount.entries()]
    .map(([key, entry]) => {
      const stores = analysis.accountStores.get(key)
      return { ...entry, stores: stores ? [...stores] : [] }
    })
    .sort((a, b) => b.passed - a.passed)
}

/** D1 イベント 1 件を画面に返す形にする */
export const buildEventView = (summary: EventSummary) => ({
  uuid: summary.event.uuid,
  title: summary.event.title,
  category: summary.event.category,
  stores: summary.event.stores,
  startDate: summary.event.startDate,
  ...(summary.event.endDate ? { endDate: summary.event.endDate } : {}),
  ...(summary.event.endedAt ? { endedAt: summary.event.endedAt } : {}),
  refs: summary.refs,
  archived: summary.archived,
  related: summary.related,
  endCandidate: summary.endCandidate
})

const scopeFilter = (scope: PostQuery['scope'], labels: Labels) => (row: PostRow) => {
  switch (scope) {
    case 'passed':
      return row.reason === undefined
    case 'dropped':
      return row.reason !== undefined
    case 'all':
      return true
    case 'gold':
      return row.gold.length > 0
    case 'gold_dropped':
      return row.gold.length > 0 && row.reason !== undefined
    case 'unlabeled':
      return row.reason === undefined && row.gold.length === 0 && labels[row.post.id] === undefined
    case 'strong':
      return row.reason === undefined && row.strong
  }
}

/**
 * チャートのヒストグラムの区間に入る投稿だけに絞り、確率の降順（同じ確率は新しい順）に並べる。
 * 母集団はチャートと同じで、イベント候補（reason が無い）のうち judge の判定があり、binIndex が bin に等しい投稿。
 * 区間は確率の比較ではなく、チャートと同じ binIndex の一致で見る（浮動小数点の境界で件数がずれないように）
 */
const inProbabilityBin = (rows: readonly PostRow[], probabilities: Map<string, number>, bin: number): PostRow[] => {
  return rows
    .flatMap((row) => {
      if (row.reason !== undefined) return []
      const probability = probabilities.get(row.post.id)
      return probability !== undefined && binIndex(probability) === bin ? [{ row, probability }] : []
    })
    .sort((a, b) => (a.probability === b.probability ? b.row.time - a.row.time : b.probability - a.probability))
    .map(({ row }) => row)
}

/** 条件に合う投稿の全件。ページの切り出しは呼び出し側で行う */
export const listFilteredPosts = (
  query: PostQuery,
  source: { analysis: Analysis; labels: Labels; judgements: Judgements }
): PostRow[] => {
  const from = query.from ? Date.parse(`${query.from}T00:00:00+09:00`) : Number.NEGATIVE_INFINITY
  const until = query.until ? Date.parse(`${query.until}T00:00:00+09:00`) + 86_400_000 : Number.POSITIVE_INFINITY
  const needle = query.q ? normalizeText(query.q) : undefined
  const account = query.account ? query.account.toLowerCase() : undefined
  const inScope = scopeFilter(query.scope, source.labels)
  const filtered = source.analysis.rows
    .filter(inScope)
    .filter((row) => !account || row.post.screenName.toLowerCase() === account)
    .filter((row) => !query.reason || row.reason === query.reason)
    .filter((row) => from <= row.time && row.time < until)
    .filter((row) => query.dedup === '0' || row.cluster.id === row.post.id)
    .filter((row) => !needle || row.normalized.includes(needle))
  // judge と bin は両方あるときだけ効く。無ければ新しい順
  return query.judge !== undefined && query.bin !== undefined
    ? inProbabilityBin(filtered, source.judgements[query.judge], query.bin)
    : filtered.sort((a, b) => b.time - a.time)
}

/** 語ごとの寄与 */
export const buildKeywords = (analysis: Analysis) => ({
  keywords: keywordStats(analysis),
  excludes: excludeStats(analysis),
  rescues: rescueStats(analysis)
})
