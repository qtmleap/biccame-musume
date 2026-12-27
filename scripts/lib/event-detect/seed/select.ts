import type { DetectPostKind } from '@biccame/shared/event-detect/post'
import { parseStatusUrl } from '../gold'
import { bodyCandidateIds } from '../seed-title'
import {
  chain,
  groupBy,
  isEndUnknown,
  jstDayOf,
  jstDayToUtcIso,
  orNull,
  resolveEnd,
  STALE_ENDED_DAYS,
  storeDayKey
} from './dates'
import type { SeedEvent } from './input'
import {
  type PostInfo,
  type QuantitySummary,
  REFERENCE_TYPES,
  type SeedPlan,
  type SeedReference,
  type SeedSelection,
  type SeedSelectOptions,
  type SeedStage
} from './select-types'
import { adoptTitles, d1CategoriesByTitle, describeReject } from './title-adoption'
import {
  categoryOf,
  explainTitle,
  MAX_LIMITED_QUANTITY,
  MIN_LIMITED_QUANTITY,
  TITLE_LIMIT,
  usableQuantity
} from './title-rules'

// seed の絞り込み: LLM イベントから、ローカル D1 に作るイベントを決める。

type Candidate = { event: SeedEvent; clef: number; startDay: string; start: string }

/** 種別ごとに、そのイベントの言及のうち最初の投稿。ongoing は使わない */
export const firstMentions = (event: SeedEvent) =>
  REFERENCE_TYPES.flatMap((type) => {
    const post = event.posts.find((mention) => mention.status === type)
    return post ? [{ type, postId: post.postId }] : []
  })

const ANNOUNCE_START = ['announce', 'start'] as const

export type AnnounceStartType = (typeof ANNOUNCE_START)[number]

/**
 * 告知・開始の参考 URL にしない投稿の種類。リプライで開始や告知をすることはほぼ無く、リプライは告知への補足・返信であることが多い。
 * リツイートは分析の段階で除かれているので来ないはずだが、来ても使わない。終了だけはリプライも使う
 * （「配布終了しました」は告知へのリプライで出されることが多い）。
 */
export const isReplyKind = (kind: DetectPostKind) => kind === 'reply' || kind === 'retweet'

/**
 * 最初の告知・開始の言及がリプライ（リツイート）になっている種別。そのイベントは作らない（リプライを飛ばして次の投稿を選ぶことはしない）。
 * posts.jsonl に無い投稿は kind が分からないので数えない（その種別は参考 URL が作れないだけ）。
 */
export const replyMentions = (event: SeedEvent, posts: ReadonlyMap<string, PostInfo>): AnnounceStartType[] =>
  firstMentions(event).flatMap(({ type, postId }) => {
    const info = posts.get(postId)
    return (type === 'announce' || type === 'start') && info !== undefined && isReplyKind(info.kind) ? [type] : []
  })

/** 最初の言及から参考 URL を作る。posts.jsonl に無い投稿の種別は作れず missing に数える */
const buildReferences = (event: SeedEvent, posts: ReadonlyMap<string, PostInfo>) => {
  const picks = firstMentions(event).map(({ type, postId }) => ({ type, postId, info: posts.get(postId) }))
  return {
    references: picks.flatMap(({ type, postId, info }): SeedReference[] =>
      info === undefined ? [] : [{ type, url: `https://x.com/${info.screenName}/status/${postId}`, kind: info.kind }]
    ),
    missing: picks.filter(({ info }) => info === undefined).length
  }
}

/** 投稿 ID → 項目。アカウント名と種類の両方が引けた投稿だけ */
const joinPostInfo = (screenNames: ReadonlyMap<string, string>, kinds: ReadonlyMap<string, DetectPostKind>) =>
  new Map(
    [...screenNames].flatMap(([id, screenName]) => {
      const kind = kinds.get(id)
      return kind === undefined ? [] : [[id, { screenName, kind }] as const]
    })
  )

const EXAMPLES = 5

const summarizeQuantities = (entries: QuantitySummary['examples']): QuantitySummary => ({
  count: entries.length,
  byQuantity: [...groupBy(entries, (entry) => String(entry.quantity))]
    .map(([quantity, group]) => ({ quantity: Number(quantity), count: group.length }))
    .sort((a, b) => a.quantity - b.quantity),
  examples: entries.slice(0, EXAMPLES)
})

/**
 * LLM イベントを、ローカル D1 に作るイベントへ絞り込む。段階ごとの除外数を数える。
 *  Clef の判定あり → 確率がしきい値以上 → 開始日あり → 期間 → D1（本番）に対応なし → ローカル D1 に未登録 →
 *  最初の告知・開始の言及がリプライではない → 参考 URL が作れる → 店舗キーが characters.json にある → ビッカメ娘の店舗である → アプリの StoreKeySchema にある →
 *  終了が分からないまま止まっていない → 題を付けられる → 同じイベントの重複を除く → 件数の上限
 */
export const selectSeedEvents = async (options: SeedSelectOptions): Promise<SeedSelection> => {
  const today = jstDayOf(options.now)
  if (today === undefined) throw new Error(`now must be an ISO timestamp: ${options.now}`)
  const stages: SeedStage[] = []
  const record = (label: string, before: number, after: number) => {
    stages.push({ label, excluded: before - after, remaining: after })
  }

  record('emulate のイベント', options.events.length, options.events.length)
  const judged = options.events.filter((event) => options.clef.has(event.posts[0].postId))
  record('Clef の判定がある（代表投稿 = 最初の言及）', options.events.length, judged.length)
  const passed = judged.flatMap((event) => {
    const clef = options.clef.get(event.posts[0].postId)
    return clef !== undefined && clef >= options.threshold ? [{ event, clef }] : []
  })
  record(`Clef の確率が ${options.threshold} 以上`, judged.length, passed.length)

  const dated = passed.flatMap(({ event, clef }): Candidate[] => {
    const start = event.startDate === undefined ? undefined : jstDayToUtcIso(event.startDate)
    return event.startDate !== undefined && start !== undefined
      ? [{ event, clef, startDay: event.startDate, start }]
      : []
  })
  record('開始日がある（暦日として正しい）', passed.length, dated.length)

  const inRange = dated.filter(
    ({ startDay }) =>
      (options.since === undefined || startDay >= options.since) &&
      (options.before === undefined || startDay < options.before)
  )
  const rangeLabel = `${options.since === undefined ? '' : options.since}〜${options.before === undefined ? '' : options.before}`
  record(`期間（開始日 ${rangeLabel}）`, dated.length, inRange.length)

  // D1 の正解データ: 参考 URL の投稿 ID と、店舗ごとの JST の開始日
  const goldPostIds = new Set(
    options.gold.flatMap((event) =>
      event.referenceUrls.flatMap(({ url }) => {
        const status = parseStatusUrl(url)
        return status ? [status.id] : []
      })
    )
  )
  const goldStoreDays = new Set(
    options.gold.flatMap((event) => {
      const day = jstDayOf(event.startDate)
      return day === undefined ? [] : event.stores.map((store) => storeDayKey(store, day))
    })
  )
  const afterGoldPosts = inRange.filter(({ event }) => !event.posts.some((mention) => goldPostIds.has(mention.postId)))
  record('D1 の参考 URL と同じ投稿を言及していない', inRange.length, afterGoldPosts.length)
  const afterGoldDays = afterGoldPosts.filter(
    ({ event, startDay }) => !goldStoreDays.has(storeDayKey(event.store, startDay))
  )
  record('D1 に同じ店舗・同じ開始日のイベントが無い', afterGoldPosts.length, afterGoldDays.length)

  const { local } = options
  const afterLocalDays = local
    ? afterGoldDays.filter(({ event, startDay }) => !local.storeDays.has(storeDayKey(event.store, startDay)))
    : afterGoldDays
  record(
    local ? 'ローカル D1 に同じ店舗・同じ開始日のイベントが無い' : 'ローカル D1 との照合（--force のため省略）',
    afterGoldDays.length,
    afterLocalDays.length
  )
  // ローカル D1 の参考 URL の投稿 ID では照合しない: 1 つの投稿が複数店舗のイベントに使われるため、--limit で一部だけ作った後に
  // 残りの店舗のイベントまで「作成済み」と見なして落としてしまう。二重作成の防止は店舗・開始日の照合で足りる

  // 参考 URL: 種別ごとに最初の言及。投稿の screen_name と kind を posts.jsonl から引けなければ、その種別は作らない
  // 最初の告知・開始の言及がリプライ（リツイート）のイベントは作らない（リプライを飛ばして次の投稿を選ぶことはしない）
  // 命名するなら本文を引く投稿も同じ集合に入れる（アカウント名・種類・本文を 1 回の走査で引くため）
  const { naming } = options
  const wanted = new Set(
    afterLocalDays.flatMap(({ event }) => [
      ...firstMentions(event).map(({ postId }) => postId),
      ...(naming ? bodyCandidateIds(event.posts) : [])
    ])
  )
  const [screenNames, kinds, bodies] = await Promise.all([
    options.lookupScreenNames(wanted),
    options.lookupKinds(wanted),
    naming ? naming.lookupBodies(wanted) : Promise.resolve(new Map<string, string>())
  ])
  const postInfo = joinPostInfo(screenNames, kinds)
  const replyFirst = { announce: 0, start: 0, both: 0 }
  const afterReply = afterLocalDays.filter(({ event }) => {
    const types = replyMentions(event, postInfo)
    if (types.length === 0) return true
    if (types.length > 1) replyFirst.both += 1
    else if (types.includes('announce')) replyFirst.announce += 1
    else replyFirst.start += 1
    return false
  })
  record('最初の告知・開始の言及がリプライ（リツイート）ではない', afterLocalDays.length, afterReply.length)
  const missing = { posts: 0 }
  const withReferences = afterReply.flatMap((candidate) => {
    const built = buildReferences(candidate.event, postInfo)
    missing.posts += built.missing
    return built.references.length > 0 ? [{ ...candidate, references: built.references }] : []
  })
  record('参考 URL を 1 件以上作れる', afterReply.length, withReferences.length)

  const inCharacters = withReferences.filter(({ event }) => options.storeKeys.has(event.store))
  record('店舗キーが characters.json にある', withReferences.length, inCharacters.length)
  const { nonBiccameStores } = options
  const isNonBiccame = (store: string) => nonBiccameStores?.has(store) === true
  const inBiccame = inCharacters.filter(({ event }) => !isNonBiccame(event.store))
  record('ビッカメ娘の店舗である（characters.json の is_biccame_musume）', inCharacters.length, inBiccame.length)
  const notBiccameMusume = {
    count: inCharacters.length - inBiccame.length,
    byStore: [
      ...groupBy(
        inCharacters.filter(({ event }) => isNonBiccame(event.store)),
        ({ event }) => event.store
      )
    ]
      .map(([store, group]) => ({ store, count: group.length }))
      .sort((a, b) => chain(b.count - a.count, a.store.localeCompare(b.store)))
  }
  const { unsupportedStores } = options
  const known = unsupportedStores ? inBiccame.filter(({ event }) => !unsupportedStores.has(event.store)) : inBiccame
  record('店舗キーがアプリの StoreKeySchema にある（air を除く）', inBiccame.length, known.length)

  // 終了が分からないまま止まっているイベント（終了予定日も終了日も無く、最後の言及が開始日より前で、開始から STALE_ENDED_DAYS 日以上）は作らない。
  // 命名（Haiku）の前に除く: 作らないイベントのために命名の呼び出しを使わない。seed --fix も同じ条件で削除する（作り直されない）
  const live = known.filter(({ event, startDay }) => {
    const { estimate } = resolveEnd(event, startDay, today)
    return !isEndUnknown(estimate === undefined ? 'has_end' : estimate.kind, startDay, today)
  })
  record(`終了不明のまま止まっていない（開始が ${STALE_ENDED_DAYS} 日以上前を除く）`, known.length, live.length)

  // タイトルを付ける（ルールの題を作り、--titles llm なら Haiku の題を検査して採用する）。
  // 同じ店舗・開始日・題の LLM イベントは、採用した題で判定し、言及の多い方（同数なら先に作られた方）だけ残す
  const ruled = live.map((candidate, index) => ({
    ...candidate,
    index,
    explained: explainTitle(candidate.event.item, candidate.event.category, candidate.startDay, options.names)
  }))
  const { adoptions, stats: namingStats } = await adoptTitles(ruled, {
    ...(naming ? { naming } : {}),
    bodies,
    names: options.names,
    d1Categories: d1CategoriesByTitle(options.d1Titles === undefined ? [] : options.d1Titles),
    ...(options.storeNames ? { storeNames: options.storeNames } : {})
  })
  const titledAll = ruled.map((entry, index) => ({ ...entry, adoption: adoptions[index] }))
  // ルールの題に戻した後の題が品質ゲートに落ちたイベントは作らない（書き込みは INSERT のみで、後から題を直せない）
  const titled = titledAll.filter((entry) => entry.adoption.gate === null)
  record('題を付けられる（ルールの題に戻したものは品質検査に通る）', live.length, titled.length)
  const untitled = titledAll.flatMap(({ event, startDay, adoption }): SeedSelection['untitled'] =>
    adoption.gate === null
      ? []
      : [
          {
            emulatedId: event.id,
            store: event.store,
            startDay,
            item: event.item,
            ruleTitle: adoption.ruleTitle,
            llmTitle: adoption.llmTitle,
            reason: describeReject(adoption.gate)
          }
        ]
  )
  const groups = groupBy(titled, (entry) => `${storeDayKey(entry.event.store, entry.startDay)}|${entry.adoption.title}`)
  const ranked = [...groups.values()].map((group) =>
    group.toSorted((a, b) =>
      chain(b.event.posts.length - a.event.posts.length, a.event.firstSeen - b.event.firstSeen, a.index - b.index)
    )
  )
  const unique = ranked.map((group) => group[0])
  record('同じ店舗・開始日・題のイベントを 1 件にまとめる', titled.length, unique.length)
  const duplicates = {
    dropped: titled.length - unique.length,
    examples: ranked
      .filter((group) => group.length > 1)
      .slice(0, EXAMPLES)
      .map((group) => ({
        store: group[0].event.store,
        startDay: group[0].startDay,
        title: group[0].adoption.title,
        kept: group[0].event.id
      }))
  }

  const newestFirst = unique.toSorted((a, b) =>
    chain(
      b.startDay.localeCompare(a.startDay),
      a.event.store.localeCompare(b.event.store),
      a.adoption.title.localeCompare(b.adoption.title),
      a.index - b.index
    )
  )
  const limited = options.limit === undefined ? newestFirst : newestFirst.slice(0, options.limit)
  record('--limit（開始日の新しい順に先頭 N 件）', newestFirst.length, limited.length)

  // 終了予定日・実終了日時は暦日として読めるものだけ。終了予定日が開始日より前なら使わない
  const counters = { invalidDays: 0 }
  const endBeforeStart: SeedSelection['endBeforeStart'] = { count: 0, examples: [] }
  const discarded: QuantitySummary['examples'] = []
  const oversized: QuantitySummary['examples'] = []
  const plans = limited.map(({ event, clef, startDay, start, adoption, references }): SeedPlan => {
    const { endIso, endsBefore, endedIso, endDay, estimate } = resolveEnd(event, startDay, today)
    if (event.endDate !== undefined && endIso === undefined) counters.invalidDays += 1
    if (endsBefore && event.endDate !== undefined) {
      endBeforeStart.count += 1
      if (endBeforeStart.examples.length < EXAMPLES)
        endBeforeStart.examples.push({ emulatedId: event.id, startDay, endDay: event.endDate })
    }
    if (event.endedAt !== undefined && endedIso === undefined) counters.invalidDays += 1
    // 配布数が小さすぎるもの（「おひとり様 N 枚」の読み違い）と大きすぎるもの（店舗全体の総数などの読み違い）は捨てる
    // （limitedQuantity が null なら配布条件は everyone）
    const quantity = event.quantity !== undefined && usableQuantity(event.quantity) ? event.quantity : null
    if (event.quantity !== undefined && event.quantity < MIN_LIMITED_QUANTITY)
      discarded.push({ emulatedId: event.id, startDay, title: adoption.title, quantity: event.quantity })
    if (event.quantity !== undefined && event.quantity > MAX_LIMITED_QUANTITY)
      oversized.push({ emulatedId: event.id, startDay, title: adoption.title, quantity: event.quantity })
    // 終了予定日も終了日も無いイベントは、最後の言及から STALE_ENDED_DAYS 日以上たっていれば最後の言及の日を終了日とみなす
    const estimatedDay = estimate !== undefined && estimate.kind === 'estimated' ? estimate.day : undefined
    const estimatedIso = estimatedDay === undefined ? undefined : jstDayToUtcIso(estimatedDay)
    return {
      emulatedId: event.id,
      store: event.store,
      item: event.item,
      title: adoption.title,
      ruleTitle: adoption.ruleTitle,
      llmTitle: adoption.llmTitle,
      titleSource: adoption.source,
      titleReject: adoption.reject ? describeReject(adoption.reject) : null,
      category: categoryOf(adoption.title, event.category),
      startDay,
      endDay,
      endedDay: orNull(endedIso === undefined ? estimatedDay : event.endedAt),
      startDate: start,
      endDate: endIso !== undefined && !endsBefore ? endIso : null,
      endedAt: orNull(endedIso === undefined ? estimatedIso : endedIso),
      endedAtEstimated: endedIso === undefined && estimatedIso !== undefined,
      limitedQuantity: quantity,
      isPreliminary: startDay > today,
      references,
      clef,
      mentions: event.posts.length
    }
  })
  return {
    plans,
    stages,
    untitled,
    duplicates,
    longTitles: plans
      .filter((plan) => [...plan.title].length > TITLE_LIMIT)
      .map(({ title, item }) => ({ title, item })),
    endBeforeStart,
    invalidDays: counters.invalidDays,
    missingPosts: missing.posts,
    replyFirst,
    notBiccameMusume,
    generic: limited.flatMap(({ event, explained }) =>
      explained.generic.length > 0 ? [{ item: event.item, removed: explained.generic }] : []
    ),
    discardedQuantities: summarizeQuantities(discarded),
    oversizedQuantities: summarizeQuantities(oversized),
    estimatedEnded: plans.filter((plan) => plan.endedAtEstimated).length,
    endUnknown: known.length - live.length,
    naming: namingStats
  }
}
