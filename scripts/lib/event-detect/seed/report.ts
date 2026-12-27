import { JUDGE_MODEL, type JudgeEndpoint } from '../judge'
import { TITLE_VERSION, type TitleProgress, type TitleTarget, titleCost } from '../seed-title'
import { chain, groupBy, jstDayOf, STALE_ENDED_DAYS } from './dates'
import { type ColumnCheck, type LocalState, type RowCounts, TABLES } from './db'
import type { QuantitySummary, SeedPlan, SeedSelection } from './select-types'
import type { NamingStats, TitleMode, TitleRejectReason, TitleSource } from './title-adoption'
import { judgeAcsta, MAX_LIMITED_QUANTITY, MIN_LIMITED_QUANTITY, TITLE_LIMIT } from './title-rules'

// seed の実行結果の出力: --report に書く内容と、標準出力のログ。

/** acsta にした作成予定と、題がアクスタなのに acsta にしなかった作成予定（アクキーと一緒の題・ackey / 名刺のカテゴリ） */
export const acstaSummary = (plans: readonly SeedPlan[]) => ({
  converted: plans
    .filter((plan) => plan.category === 'acsta')
    .map(({ emulatedId, store, startDay, title }) => ({ emulatedId, store, startDay, title })),
  kept: plans.flatMap(({ emulatedId, store, startDay, title, category }) => {
    const verdict = judgeAcsta(title, category)
    return verdict === 'keep_ackey' || verdict === 'keep_category'
      ? [{ emulatedId, store, startDay, title, category, verdict }]
      : []
  })
})

/** タイトルごとの作成数（多い順、同数は五十音順） */
export const titleCounts = (plans: readonly SeedPlan[]) =>
  [...groupBy(plans, (plan) => plan.title)]
    .map(([title, group]) => ({ title, count: group.length }))
    .sort((a, b) => chain(b.count - a.count, a.title.localeCompare(b.title)))

export type SeedRunOptions = {
  /** .cache/event-detect */
  dir: string
  /** レポートとバックアップを書ける場所（.cache） */
  cacheRoot: string
  charactersPath: string
  dbPath: string
  apply: boolean
  threshold: number
  since?: string
  before?: string
  force: boolean
  limit?: number
  reportPath: string
  /** 実行時刻（ISO） */
  now: string
  /** タイトルの付け方。llm は Haiku で命名（環境変数 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN が必要）、rule はルールベース */
  titles: TitleMode
  /** 命名の同時リクエスト数 (default: DEFAULT_TITLE_CONCURRENCY) */
  concurrency?: number
  /** Haiku の endpoint。省略（titles が llm のとき）は環境変数から作る */
  endpoint?: JudgeEndpoint
  onTitleProgress?: (progress: TitleProgress) => void
  onTitleError?: (target: TitleTarget, error: unknown) => void
}

/** 命名の同時リクエスト数の既定 */
export const DEFAULT_TITLE_CONCURRENCY = 16

export type SeedRun = {
  selection: SeedSelection
  checks: ColumnCheck[]
  local: LocalState | undefined
  counts: RowCounts
  clef: { judged: number; invalid: number }
  gold: number
  reportPath: string
  /** --apply で書いたとき。書く件数が 0 なら undefined */
  applied?: { backupPath: string; before: RowCounts; after: RowCounts }
}

/** --report に書く内容。作るイベントの一覧と、絞り込みの経過 */
export const seedReport = (options: SeedRunOptions, run: SeedRun) => ({
  generatedAt: options.now,
  mode: options.apply ? 'apply' : 'dry-run',
  db: options.dbPath,
  threshold: options.threshold,
  since: options.since === undefined ? null : options.since,
  before: options.before === undefined ? null : options.before,
  force: options.force,
  limit: options.limit === undefined ? null : options.limit,
  titles: options.titles,
  titleModel: options.titles === 'llm' ? { model: JUDGE_MODEL, version: TITLE_VERSION } : null,
  minLimitedQuantity: MIN_LIMITED_QUANTITY,
  maxLimitedQuantity: MAX_LIMITED_QUANTITY,
  staleEndedDays: STALE_ENDED_DAYS,
  stages: run.selection.stages,
  untitled: run.selection.untitled,
  duplicates: run.selection.duplicates,
  longTitles: run.selection.longTitles,
  endBeforeStart: run.selection.endBeforeStart,
  discardedQuantities: run.selection.discardedQuantities,
  oversizedQuantities: run.selection.oversizedQuantities,
  replyFirst: run.selection.replyFirst,
  notBiccameMusume: run.selection.notBiccameMusume,
  estimatedEnded: run.selection.estimatedEnded,
  endUnknown: run.selection.endUnknown,
  acsta: acstaSummary(run.selection.plans),
  naming: run.selection.naming ? run.selection.naming : null,
  events: run.selection.plans.map((plan) => ({
    title: plan.title,
    ruleTitle: plan.ruleTitle,
    llmTitle: plan.llmTitle,
    titleSource: plan.titleSource,
    titleReject: plan.titleReject,
    item: plan.item,
    store: plan.store,
    category: plan.category,
    startDate: plan.startDay,
    endDate: plan.endDay,
    endedAt: plan.endedDay,
    endedAtEstimated: plan.endedAtEstimated,
    isPreliminary: plan.isPreliminary,
    limitedQuantity: plan.limitedQuantity,
    referenceUrls: plan.references,
    clef: plan.clef,
    mentions: plan.mentions,
    emulatedId: plan.emulatedId
  }))
})

const TOP_TITLES = 20
/** dry-run のログに出す「item → title」の行数の上限。全件はレポートにある */
const TITLE_LISTING = 100
/** ログに出す「ルールの題 → 採用した題」の変化の行数の上限 */
const CHANGE_LISTING = 40
const STAGE_WIDTH = 66

const FALLBACK_REASONS: readonly TitleRejectReason[] = ['empty', 'too_long', 'bracket', 'name', 'category']
/** ログに出す「D1 の同名の企画と配布物の種別が違う」で戻した例の行数の上限。全件はレポート */
const CATEGORY_LISTING = 10
const TITLE_SOURCES: readonly TitleSource[] = ['llm', 'fallback', 'rule']

/** 命名のログ。呼び出し数・保存済み・失敗・検査落ちとその内訳、費用の概算（judge と同じ単価） */
const describeNaming = (naming: NamingStats): string[] => {
  const mismatched = naming.rejects.filter((entry) => entry.reason === 'category')
  return [
    `命名（${JUDGE_MODEL} / ${TITLE_VERSION}）: リクエスト ${naming.requests} 件 = 呼んだ ${naming.called} / 保存済み ${naming.cached} / 失敗 ${naming.failed}（429=${naming.stats.rateLimited} 5xx=${naming.stats.serverErrors} 作り直し=${naming.stats.invalid}）`,
    `  tokens in=${naming.inputTokens} out=${naming.outputTokens} 概算 $${titleCost(naming.inputTokens, naming.outputTokens).toFixed(3)}（入力 $0.10 / 出力 $0.50 per 1M。保存済みの分は含まない）`,
    `  検査落ちでルールの題に戻した: ${FALLBACK_REASONS.reduce((sum, reason) => sum + naming.fallbacks[reason], 0)} 件（${FALLBACK_REASONS.map((reason) => `${reason}=${naming.fallbacks[reason]}`).join(' ')}）/ 呼び出し失敗でルールの題に戻した: ${naming.fallbacks.call_failed} 件`,
    ...naming.rejects
      .filter((entry) => entry.reason !== 'category')
      .map(
        (entry) =>
          `    ${entry.store} ${entry.startDay} [${entry.item}] 命名=${entry.llmTitle === null ? '（なし）' : entry.llmTitle} 理由=${entry.reject} → ルール: ${entry.ruleTitle}${entry.gate === null ? '' : `（作らない: ${entry.gate}）`}`
      ),
    `  D1 の同名の企画とは配布物の種別が違うため、ルールの題に戻した: ${mismatched.length} 件${mismatched.length > CATEGORY_LISTING ? `（先頭 ${CATEGORY_LISTING} 件。全件はレポート）` : ''}`,
    ...mismatched
      .slice(0, CATEGORY_LISTING)
      .map(
        (entry) =>
          `    ${entry.store} ${entry.startDay} [${entry.item}] 命名=${entry.llmTitle === null ? '（なし）' : entry.llmTitle} 理由=${entry.reject} → ルール: ${entry.ruleTitle} → ${entry.gate === null ? `採用: ${entry.title}` : `作らない（品質ゲート: ${entry.gate}）`}`
      )
  ]
}

/** 1 文字の表示幅。全角は 2 桁 */
const charWidth = (char: string) => {
  const code = char.codePointAt(0)
  return code !== undefined && code > 0x2e7f ? 2 : 1
}

/** 全角を 2 桁として数えて右を空白で埋める（日本語の表の桁を揃える） */
const padDisplay = (text: string, width: number) =>
  `${text}${' '.repeat(Math.max(0, width - [...text].reduce((sum, char) => sum + charWidth(char), 0)))}`

const describeQuantities = (summary: QuantitySummary) =>
  `${summary.count} 件${summary.count > 0 ? `（配布数別 ${summary.byQuantity.map((entry) => `${entry.quantity}×${entry.count}`).join(' ')}）` : ''}${summary.examples.map((example) => `\n  ${example.emulatedId} ${example.startDay} ${example.title} quantity=${example.quantity}`).join('')}`

/** 実行結果のログ（標準出力に出す行） */
export const describeSeed = (options: SeedRunOptions, run: SeedRun): string[] => {
  const { selection } = run
  const range = `${options.since === undefined ? '' : options.since}〜${options.before === undefined ? '' : options.before}`
  const total = (counts: RowCounts) => TABLES.map((table) => `${table}=${counts[table]}`).join(' ')
  const acsta = acstaSummary(selection.plans)
  return [
    `seed: ${options.apply ? '--apply（ローカル D1 に書く）' : '--dry-run（書かない）'} しきい値=${options.threshold} 期間=${range} force=${options.force} titles=${options.titles}`,
    `db: ${options.dbPath}`,
    `材料: emulate=${run.selection.stages[0].remaining} 件 / Clef の判定=${run.clef.judged} 件（読めないキャッシュ ${run.clef.invalid}） / D1 の正解データ=${run.gold} 件${run.local ? ` / ローカル D1 の開始日を読めない行=${run.local.invalid}` : ''}`,
    '',
    '列の確認（PRAGMA table_info）:',
    ...run.checks.map(
      (check) =>
        `  ${check.table.padEnd(22)} 書く列 ${check.written.length} / テーブルの列 ${check.columns}  テーブルに無い列=${check.absent.length}  書かない必須列=${check.uncovered.length}`
    ),
    '',
    `${padDisplay('段階', STAGE_WIDTH)}${'除外'.padStart(7)}${'残り'.padStart(7)}`,
    ...selection.stages.map(
      (stage) =>
        `${padDisplay(stage.label, STAGE_WIDTH)}${String(stage.excluded).padStart(7)}${String(stage.remaining).padStart(7)}`
    ),
    '',
    `作成${options.apply ? '' : '予定'}: ${selection.plans.length} 件（参考 URL ${selection.plans.reduce((sum, plan) => sum + plan.references.length, 0)} 件、うち開始前 ${selection.plans.filter((plan) => plan.isPreliminary).length} 件）`,
    `題を付けられず作らなかった LLM イベント（ルールの題に戻した題が品質ゲートに落ちた）: ${selection.untitled.length} 件${selection.untitled.map((entry) => `\n  ${entry.store} ${entry.startDay} [${entry.item}] ルールの題=${entry.ruleTitle} 命名=${entry.llmTitle === null ? '（なし）' : entry.llmTitle} 理由=${entry.reason}`).join('')}`,
    `重複で除いた LLM イベント: ${selection.duplicates.dropped} 件${selection.duplicates.examples.map((example) => `\n  ${example.store} ${example.startDay} ${example.title}（残した ${example.kept}）`).join('')}`,
    `${TITLE_LIMIT} 文字を超えるタイトル: ${selection.longTitles.length} 件${selection.longTitles.map((entry) => `\n  ${entry.title}（item: ${entry.item}）`).join('')}`,
    `endDate が startDate より前で null にした: ${selection.endBeforeStart.count} 件${selection.endBeforeStart.examples.map((example) => `\n  ${example.emulatedId} start=${example.startDay} end=${example.endDay}`).join('')}`,
    `配布数が ${MIN_LIMITED_QUANTITY} 未満で捨てた（limited_quantity なし・配布条件は everyone）: ${describeQuantities(selection.discardedQuantities)}`,
    `配布数が ${MAX_LIMITED_QUANTITY} を超えて捨てた（limited_quantity なし・配布条件は everyone）: ${describeQuantities(selection.oversizedQuantities)}`,
    `終了の情報が無く、最後の言及から ${STALE_ENDED_DAYS} 日以上たっていて、最後の言及の日を終了日（endedAt）に推定で入れた: ${selection.estimatedEnded} 件（基準日 ${jstDayOf(options.now)}）`,
    `終了が分からないまま止まっている（終了予定日も終了日も無く、最後の言及が開始日より前で、開始から ${STALE_ENDED_DAYS} 日以上）ため作らなかった: ${selection.endUnknown} 件（基準日 ${jstDayOf(options.now)}）`,
    `題がアクスタ（アクスタ・アクリルスタンド。アクキーを含まない）の other を acsta にして作る: ${acsta.converted.length} 件${acsta.converted.map((entry) => `\n  ${entry.store} ${entry.startDay} [${entry.title}]`).join('')}`,
    `題がアクスタだが acsta にしなかった（アクキーと一緒の題・ackey / 名刺のカテゴリ）: ${acsta.kept.length} 件${acsta.kept.map((entry) => `\n  ${entry.store} ${entry.startDay} [${entry.title}] category=${entry.category}（${entry.verdict === 'keep_ackey' ? 'アクキーと一緒' : 'カテゴリが other ではない'}）`).join('')}`,
    `暦日として読めず null にした endDate / endedAt: ${selection.invalidDays} 件`,
    `参考 URL の投稿が posts.jsonl に無く、作れなかった種別: ${selection.missingPosts} 件`,
    `ビッカメ娘の店舗ではない（characters.json の is_biccame_musume が false）ため作らなかった: ${selection.notBiccameMusume.count} 件${selection.notBiccameMusume.count > 0 ? `（${selection.notBiccameMusume.byStore.map((entry) => `${entry.store}×${entry.count}`).join(' ')}）` : ''}`,
    `最初の告知・開始の言及がリプライ（リツイート）のため作らなかった: ${selection.replyFirst.announce + selection.replyFirst.start + selection.replyFirst.both} 件（告知=${selection.replyFirst.announce} 開始=${selection.replyFirst.start} 両方=${selection.replyFirst.both}）`,
    `一般則（〜たん）で取り除いた語: ${selection.generic.length} 件${selection.generic.map((entry) => `\n  ${entry.item} → ${entry.removed.join(', ')}`).join('')}`,
    '',
    ...(selection.naming ? [...describeNaming(selection.naming), ''] : []),
    `タイトルの出どころ（作成${options.apply ? '' : '予定'}の ${selection.plans.length} 件）: ${TITLE_SOURCES.map((source) => `${source}=${selection.plans.filter((plan) => plan.titleSource === source).length}`).join(' ')}`,
    `ルールの題から変わったタイトル: ${selection.plans.filter((plan) => plan.title !== plan.ruleTitle).length} 件（先頭 ${CHANGE_LISTING} 件。全件はレポート）`,
    ...selection.plans
      .filter((plan) => plan.title !== plan.ruleTitle)
      .slice(0, CHANGE_LISTING)
      .map((plan) => `  ${plan.store} ${plan.startDay} [${plan.ruleTitle}] → ${plan.title}`),
    '',
    `タイトル上位 ${TOP_TITLES}:`,
    ...titleCounts(selection.plans)
      .slice(0, TOP_TITLES)
      .map((entry) => `  ${String(entry.count).padStart(4)}  ${entry.title}`),
    ...(options.apply
      ? []
      : [
          '',
          `item → title（先頭 ${Math.min(TITLE_LISTING, selection.plans.length)} 件。全件はレポート）:`,
          ...selection.plans
            .slice(0, TITLE_LISTING)
            .map((plan) => `  ${plan.store} ${plan.startDay} [${plan.item}] → ${plan.title}`)
        ]),
    '',
    `ローカル D1 の件数（書く前）: ${total(run.counts)}`,
    ...(run.applied
      ? [
          `バックアップ: ${run.applied.backupPath}`,
          `書き込み後: ${total(run.applied.after)}`,
          `増えた件数: ${TABLES.map((table) => `${table}=+${run.applied ? run.applied.after[table] - run.applied.before[table] : 0}`).join(' ')}`
        ]
      : [
          options.apply ? '書く件数が 0 件のため、書き込みもバックアップもしていない' : '書き込みなし（--apply で書く）'
        ]),
    `レポート: ${run.reportPath}`
  ]
}
