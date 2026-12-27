import { z } from 'zod'
import { ExcludeGroupSchema, KeywordGroupSchema } from './viewer-posts'

// ビューワの集計（概要・語ごとの寄与）の API の形。

/** 投稿・イベント候補・D1 イベントの件数。年別・アカウント別・全体で同じ数え方をする */
const StatCountsSchema = z.object({
  /** アーカイブの投稿数 */
  posts: z.number().int().nonnegative(),
  /** 機械フィルタを通過した投稿。LLM・Clef の判定前 */
  candidates: z.number().int().nonnegative(),
  /** 参考 URL が D1 イベントに使われている投稿 */
  goldPosts: z.number().int().nonnegative(),
  /** D1 の検証済みイベント。年別は開始日の年、アカウント別は characters.json の 1 店舗で数える */
  events: z.number().int().nonnegative()
})

/** イベント候補への LLM・Clef の判定の件数。判定はローカルのキャッシュから数える（D1 には無い） */
const JudgementCountsSchema = z.object({
  /** イベント候補のうち、LLM（Claude Haiku 5.5）が確率 0.5 以上と判定した投稿の数 */
  llm: z.number().int().nonnegative(),
  /** イベント候補のうち、LLM の判定がある投稿の数 */
  llmJudged: z.number().int().nonnegative(),
  /** イベント候補のうち、Clef が確率 0.5 以上と判定した投稿の数 */
  clef: z.number().int().nonnegative(),
  /** イベント候補のうち、Clef の判定がある投稿の数。精度評価のサンプルだけなので候補の一部 */
  clefJudged: z.number().int().nonnegative()
})

/** emulate コマンドが作ったイベントの件数。エミュレートの結果はローカルのファイルで、D1 には入っていない */
const EmulatedCountsSchema = z.object({
  /** emulate が作ったイベントの数。開始を見ていないもの（startUnknown）も含む */
  emulated: z.number().int().nonnegative(),
  /** そのうち終了報告または告知の終了予定日があるイベントの数（予定日が未来でも数える） */
  emulatedEnded: z.number().int().nonnegative()
})

export const SummarySchema = z.object({
  source: z.object({
    archive: z.string().nonempty(),
    posts: z.number().int().nonnegative(),
    /** 実際の投稿の最古・最新の投稿日時。投稿が 0 件なら null */
    oldest: z.iso.datetime().nullable(),
    newest: z.iso.datetime().nullable(),
    /** アーカイブの取得が最後まで終わったか。false なら投稿が欠けうる */
    complete: z.boolean(),
    pages: z.number().int().nonnegative(),
    goldFetchedAt: z.iso.datetime(),
    events: z.number().int().nonnegative(),
    /** emulate の結果ファイルの更新時刻。emulate を実行していなければ null（emulated・emulatedEnded は 0） */
    emulatedAt: z.iso.datetime().nullable()
  }),
  // llm・llmJudged・clef・clefJudged・emulated・emulatedEnded は年別の合計
  totals: StatCountsSchema.extend(JudgementCountsSchema.shape).extend(EmulatedCountsSchema.shape).extend({
    /** 投稿のあるアカウント数 */
    accounts: z.number().int().nonnegative(),
    /** そのうち characters.json の店舗に対応するアカウント数（store が null でない行） */
    storeAccounts: z.number().int().nonnegative()
  }),
  /** JST の暦年ごと。昇順。投稿が無くても D1 イベントや emulate のイベントがある年は含む。emulated は開始日の年、開始日が無ければ最初の言及の年で数える */
  years: z.array(
    StatCountsSchema.extend(JudgementCountsSchema.shape)
      .extend(EmulatedCountsSchema.shape)
      .extend({ year: z.number().int() })
  ),
  /** 投稿数の降順。同数はアカウント名（小文字）の昇順 */
  accounts: z.array(
    StatCountsSchema.extend(EmulatedCountsSchema.shape).extend({
      screenName: z.string().nonempty(),
      /** characters.json の店舗。X アカウントの無い店舗は載らず、店舗に対応しないアカウントは null。emulated は店舗のイベントで数え、null なら 0 */
      store: z.string().nonempty().nullable()
    })
  ),
  labels: z.object({
    total: z.number().int().nonnegative(),
    event: z.number().int().nonnegative(),
    notEvent: z.number().int().nonnegative(),
    unsure: z.number().int().nonnegative()
  })
})

export type Summary = z.infer<typeof SummarySchema>

export const KeywordStatSchema = z.object({
  keyword: z.string().nonempty(),
  group: KeywordGroupSchema,
  disabled: z.boolean(),
  posts: z.number().int().nonnegative(),
  gold: z.number().int().nonnegative(),
  onlyPosts: z.number().int().nonnegative(),
  onlyGold: z.number().int().nonnegative()
})

export const ExcludeStatSchema = z.object({
  keyword: z.string().nonempty(),
  group: ExcludeGroupSchema,
  disabled: z.boolean(),
  posts: z.number().int().nonnegative(),
  gold: z.number().int().nonnegative(),
  rescuedGold: z.number().int().nonnegative(),
  onlyPosts: z.number().int().nonnegative(),
  droppedGold: z.number().int().nonnegative()
})

/** 救済語の寄与。除外語に当たったが救済語で通過した投稿を数える */
export const RescueStatSchema = z.object({
  keyword: z.string().nonempty(),
  /** keyword は RESCUE_KEYWORDS の固定の語、character はキャラクター名（○○たん） */
  kind: z.enum(['keyword', 'character']),
  /** 通過した投稿のうち、除外語に当たり、この語を含む件数（この語が守っている投稿） */
  posts: z.number().int().nonnegative(),
  /** posts のうち、当たった救済語がこの語だけの件数（この語が無ければ除外される） */
  onlyPosts: z.number().int().nonnegative(),
  /** posts のうち正解 */
  gold: z.number().int().nonnegative()
})

export type RescueStat = z.infer<typeof RescueStatSchema>

export const KeywordsResponseSchema = z.object({
  keywords: z.array(KeywordStatSchema),
  excludes: z.array(ExcludeStatSchema),
  /** 救済した投稿の降順。同数は語の昇順 */
  rescues: z.array(RescueStatSchema)
})

export const KeywordsRequestSchema = z.object({
  disabled: z.array(z.string().nonempty()),
  disabledExcludes: z.array(z.string().nonempty()).default([])
})
