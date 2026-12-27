import type { CallStats } from '../judge'
import { buildTitleTarget, pickBodies, TITLE_MAX_LENGTH, type TitleRun, type TitleTarget } from '../seed-title'
import { groupBy } from './dates'
import type { SeedEvent } from './input'
import { GENERIC_NAME, GENERIC_TITLES, promptCategory, sameKind, type TitleExplanation } from './title-rules'

// seed の題の検査と採用: Haiku が返した題を検査し、落ちたらルールの題に戻して品質ゲートにかける。

/** `--titles` の値。llm は Claude Haiku で D1 流に命名し、rule はルールベースの題だけ（explainTitle） */
export type TitleMode = 'llm' | 'rule'

/** 題の出どころ。llm=Haiku の題を採用 / rule=--titles rule / fallback=llm のはずが検査落ち・呼び出し失敗でルールの題 */
export type TitleSource = 'llm' | 'rule' | 'fallback'

/**
 * ルールの題に戻した理由。category は、題が D1 の既存タイトルとちょうど一致するのに、D1 でその題を持つイベントの category に
 * 今回のイベントの category が 1 つも無い（D1 の同名の企画とは配布物の種別が違う）こと。
 */
export type TitleRejectReason = 'empty' | 'too_long' | 'bracket' | 'name' | 'category' | 'call_failed'

export type TitleReject = {
  reason: TitleRejectReason
  /** 見つけた括弧・語、長さ（理由の補足） */
  detail: string
}

/** 括弧類。補足を付けない規則（D1 の 442 件でも括弧付きは 2 件だけ） */
const BRACKETS = /[()（）【】「」『』[\]［］]/

/** 題の前後の空白を除き、NFKC で揃える（ルールベースの題と同じ正規化。全角の数字・括弧は半角になる） */
export const normalizeTitle = (title: string) => title.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** 日本語の 1 文字（かな・カタカナ・漢字。「ー」「、」のような記号も含む） */
const JAPANESE_CHAR = '[\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Han}]'
const JAPANESE_GAP = new RegExp(`(?<=${JAPANESE_CHAR}) +(?=${JAPANESE_CHAR})`, 'gu')

/**
 * 日本語どうしの間の半角空白を詰める（D1 のタイトルの表記。「ビッ旅 名刺」→「ビッ旅名刺」）。
 * 英数字に接する空白は残す。ルールの題に戻すときだけ使い、Haiku の題には触れない。
 */
export const squeezeJapaneseSpaces = (title: string) => title.replace(JAPANESE_GAP, '')

/** D1 のタイトルとの突き合わせに使う鍵。NFKC・空白除去の後の文字列（「ビッ旅 名刺」と「ビッ旅名刺」は同じ題） */
export const d1TitleKey = (title: string) => title.normalize('NFKC').replace(/\s+/g, '')

/** D1 のタイトル（d1TitleKey）→ そのタイトルを持つ D1 イベントの category 一覧 */
export const d1CategoriesByTitle = (events: readonly { title: string; category: string }[]) =>
  new Map(
    [...groupBy(events, (event) => d1TitleKey(event.title))].map(
      ([key, group]) => [key, [...new Set(group.map((event) => event.category))]] as const
    )
  )

/**
 * 命名の出力の検査: 空でない / TITLE_MAX_LENGTH 文字以内 / 括弧類を含まない / キャラ名・店舗名を含まない。
 * terms はその店舗のキャラ名・店舗名と seedNameTerms（全店舗の名前）。characters.json に無い「〜たん」も名前と見なす。
 * title は normalizeTitle 済みのものを渡す。
 */
export const checkTitle = (title: string, terms: readonly string[]): { ok: true } | ({ ok: false } & TitleReject) => {
  if (title === '') return { ok: false, reason: 'empty', detail: '' }
  const length = [...title].length
  if (length > TITLE_MAX_LENGTH) return { ok: false, reason: 'too_long', detail: String(length) }
  const bracket = BRACKETS.exec(title)
  if (bracket) return { ok: false, reason: 'bracket', detail: bracket[0] }
  const named = terms.find((term) => title.includes(term))
  const generic = title.match(GENERIC_NAME)
  if (named !== undefined) return { ok: false, reason: 'name', detail: named }
  if (generic) return { ok: false, reason: 'name', detail: generic[0] }
  return { ok: true }
}

/** 命名の規則 3 の説明語。D1 の古い登録（「1月限定名刺配布開始」など）が手本に混ざると、規則と手本が食い違う */
const DESCRIPTIVE_WORDS = /配布|プレゼント|開始|先行|追加|イベント|デザイン|ver/i

/**
 * 命名の手本に載せてよい D1 のタイトルか。出力の検査（checkTitle）に通り、かつ規則 3 の説明語を含まないもの。
 * 説明語は出力の検査には使わない（検査は空・長さ・括弧・名前だけ）。手本の食い違いを避けるためだけの絞り込み。
 */
export const isExampleTitle = (title: string, terms: readonly string[]) => {
  const normalized = normalizeTitle(title)
  return checkTitle(normalized, terms).ok && !DESCRIPTIVE_WORDS.test(normalized)
}

/**
 * ルールの題に戻した後の題が、D1 に書ける題かの検査（品質ゲート）に落ちた理由。
 * checkTitle の理由（empty / too_long / bracket / name）に、descriptive=配布物の名前でなく説明が残っている、
 * generic=D1 に前例が無い汎用名（other の既定名）を足したもの。
 */
export type TitleGateReject = {
  reason: TitleRejectReason | 'descriptive' | 'generic'
  detail: string
}

/**
 * ルールの題に戻した後の題の品質ゲート。通れば null。
 * checkTitle（空・長さ・括弧類・キャラ名・店舗名）に通り、規則 3 の説明語（DESCRIPTIVE_WORDS）を含まず、
 * D1 に前例が無い汎用名 GENERIC_TITLES と一致しないこと。
 * 限定名刺・通常名刺・アクキーの既定名は D1 に実在するタイトルなので、汎用名には数えない。
 */
export const gateTitle = (title: string, terms: readonly string[]): TitleGateReject | null => {
  const check = checkTitle(title, terms)
  if (!check.ok) return { reason: check.reason, detail: check.detail }
  const descriptive = DESCRIPTIVE_WORDS.exec(title)
  if (descriptive) return { reason: 'descriptive', detail: descriptive[0] }
  return GENERIC_TITLES.includes(title) ? { reason: 'generic', detail: title } : null
}

/** 採用した題と、その経緯 */
export type TitleAdoption = {
  title: string
  ruleTitle: string
  /** Haiku が返した題（正規化後）。呼んでいない・失敗したときは null */
  llmTitle: string | null
  source: TitleSource
  /** fallback の理由 */
  reject: TitleReject | null
  /**
   * ルールの題に戻した題（fallback）が品質ゲートに落ちた理由。落ちたイベントは作らない。
   * llm（検査済み）と rule（--titles rule は命名しない下書きの題で、ゲートをかけない）は null
   */
  gate: TitleGateReject | null
}

export const describeReject = (reject: TitleReject | TitleGateReject) =>
  reject.detail === '' ? reject.reason : `${reject.reason}(${reject.detail})`

/** 命名の集計。範囲は、選別を通って命名したイベント全体（重複の除去・--limit の前） */
export type NamingStats = {
  /** 同じ内容を 1 件にまとめた後のリクエスト数 */
  requests: number
  called: number
  cached: number
  failed: number
  stats: CallStats
  inputTokens: number
  outputTokens: number
  /** ルールの題に戻したイベントの数（理由別。call_failed は呼び出し失敗） */
  fallbacks: Record<TitleRejectReason, number>
  /** ルールの題に戻したイベント。title は採用する題（ルールの題の日本語どうしの空白を詰めたもの）。gate があれば作らない */
  rejects: {
    store: string
    startDay: string
    item: string
    llmTitle: string | null
    ruleTitle: string
    title: string
    reason: TitleRejectReason
    reject: string
    /** 戻した題が品質ゲートに落ちて、イベントを作らないことにした理由。通ったら null */
    gate: string | null
  }[]
}

/** Haiku で命名するのに要るもの（--titles llm） */
export type TitleNaming = {
  /** 命名の指示（D1 の手本つき。titleSystem） */
  system: string
  /** 投稿 ID → 本文。lookupScreenNames と同じ ID の集合（同じ Set）で呼ぶ */
  lookupBodies: (ids: ReadonlySet<string>) => Promise<ReadonlyMap<string, string>>
  /** 命名を流す（保存済みは呼ばない）。1 件の失敗では止まらず、題が無いリクエストは結果に含めない */
  run: (targets: readonly TitleTarget[]) => Promise<TitleRun>
}

const ruleAdoption = (ruleTitle: string): TitleAdoption => ({
  title: ruleTitle,
  ruleTitle,
  llmTitle: null,
  source: 'rule',
  reject: null,
  gate: null
})

/**
 * 選別を通ったイベントにタイトルを付ける。naming が無ければルールの題（--titles rule）。
 * あれば、イベントごとに命名のリクエスト（item・カテゴリ・開始日・禁止語・投稿本文）を作って流し、
 * 返った題を normalizeTitle → checkTitle で検査する。通れば llm、落ちたら（呼び出しが失敗して題が無いときも）
 * ルールの題に戻して fallback にし、理由を残す。ルールの題はそのまま書けるとは限らないので、戻した題には
 * 品質ゲート（gateTitle）をかけ、落ちた理由を adoption.gate に残す（落ちたイベントは selectSeedEvents が作らない）。
 * --titles rule のルールの題はゲートをかけない: 2026-10-09 の rule の dry-run では 724 件中 171 件が括弧・説明語・汎用名などで落ち、
 * 命名しない下書きとして全件を確かめるための題だから。
 */
export const adoptTitles = async (
  entries: readonly { event: SeedEvent; startDay: string; explained: TitleExplanation }[],
  context: {
    naming?: TitleNaming
    bodies: ReadonlyMap<string, string>
    names: readonly string[]
    /** D1 のタイトル（d1TitleKey）→ そのタイトルを持つ D1 イベントの category 一覧 */
    d1Categories: ReadonlyMap<string, readonly string[]>
    storeNames?: ReadonlyMap<string, readonly string[]>
  }
): Promise<{ adoptions: TitleAdoption[]; stats: NamingStats | undefined }> => {
  const { naming } = context
  if (naming === undefined)
    return { adoptions: entries.map(({ explained }) => ruleAdoption(explained.title)), stats: undefined }
  const forbiddenOf = (store: string) => {
    const own = context.storeNames ? context.storeNames.get(store) : undefined
    return own === undefined ? [] : own
  }
  const targets = entries.map(({ event, startDay }) =>
    buildTitleTarget(naming.system, {
      item: event.item,
      category: promptCategory(event.category),
      startDay,
      forbidden: forbiddenOf(event.store),
      bodies: pickBodies(event.posts, context.bodies)
    })
  )
  const run = await naming.run(targets)
  const fallbacks: NamingStats['fallbacks'] = {
    empty: 0,
    too_long: 0,
    bracket: 0,
    name: 0,
    category: 0,
    call_failed: 0
  }
  const rejects: NamingStats['rejects'] = []
  const adoptions = entries.map(({ event, startDay, explained }, index): TitleAdoption => {
    const ruleTitle = explained.title
    // 題の検査の禁止語: その店舗のキャラ名・店舗名と、全店舗の名前
    const terms = [...forbiddenOf(event.store).map((name) => name.normalize('NFKC')), ...context.names]
    const raw = run.titles.get(targets[index].key)
    const llmTitle = raw === undefined ? null : normalizeTitle(raw)
    const fallback = (reject: TitleReject): TitleAdoption => {
      // D1 のタイトルは日本語の間に空白を置かないので、ルールの題が item の空白を引き継いでいたら詰める
      const title = squeezeJapaneseSpaces(ruleTitle)
      const gate = gateTitle(title, terms)
      fallbacks[reject.reason] += 1
      rejects.push({
        store: event.store,
        startDay,
        item: event.item,
        llmTitle,
        ruleTitle,
        title,
        reason: reject.reason,
        reject: describeReject(reject),
        gate: gate === null ? null : describeReject(gate)
      })
      return { title, ruleTitle, llmTitle, source: 'fallback', reject, gate }
    }
    if (llmTitle === null) return fallback({ reason: 'call_failed', detail: '' })
    const check = checkTitle(llmTitle, terms)
    if (!check.ok) return fallback({ reason: check.reason, detail: check.detail })
    // D1 に同じ題の企画があるのに配布物の種別が違うなら、同じ企画の表記に揃えたのではなく別物に付けた題なので採用しない
    // （acsta と other は同じ種別とみなす: D1 はまだ other のままで、アクスタは題で後から acsta にする）
    const d1 = context.d1Categories.get(d1TitleKey(llmTitle))
    if (d1 !== undefined && !d1.some((category) => sameKind(category) === sameKind(event.category)))
      return fallback({ reason: 'category', detail: `D1=${d1.join('/')} 今回=${event.category}` })
    return { title: llmTitle, ruleTitle, llmTitle, source: 'llm', reject: null, gate: null }
  })
  const { progress } = run
  return {
    adoptions,
    stats: {
      requests: progress.total,
      called: progress.called,
      cached: progress.cached,
      failed: progress.failed,
      stats: progress.stats,
      inputTokens: progress.inputTokens,
      outputTokens: progress.outputTokens,
      fallbacks,
      rejects
    }
  }
}
