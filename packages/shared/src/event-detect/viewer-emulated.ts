import { z } from 'zod'
import { ExtractionConditionsSchema } from './extraction'
import { PostViewSchema } from './viewer-posts'

// ビューワの登録漏れ候補と LLM イベント（emulate）の API の形。

/** 抽出（scripts/lib/event-detect/extract.ts）の状態。進行順に並べる */
export const GAP_STATUSES = ['announce', 'start', 'ongoing', 'end'] as const

export const GapStatusSchema = z.enum(GAP_STATUSES)

export type GapStatus = z.infer<typeof GapStatusSchema>

export const GapCategorySchema = z.enum(['limited_card', 'regular_card', 'ackey', 'acsta', 'other'])

/** 本文の日付候補から選んだ YYYY-MM-DD（実在しない日付も含みうるので ISO 日付としては検証しない） */
const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const GapStatusCountsSchema = z.object({
  announce: z.number().int().nonnegative(),
  start: z.number().int().nonnegative(),
  ongoing: z.number().int().nonnegative(),
  end: z.number().int().nonnegative()
})

/**
 * Clef による再確認（scripts/lib/event-detect/emulate.ts の VerifyRecord）。choice と probabilities のキーは
 * その時点の候補のイベント ID か 'new'。
 */
export const GapVerifySchema = z.object({
  choice: z.string().nonempty(),
  /** 選ばれた選択肢の確率 */
  probability: z.number(),
  probabilities: z.record(z.string().nonempty(), z.number()),
  /** 既存のイベントへ合流させたか。false で choice がイベント ID なら、しきい値に届かず見送った */
  merged: z.boolean()
})

export type GapVerify = z.infer<typeof GapVerifySchema>

export const GapEventSchema = z.object({
  conditions: ExtractionConditionsSchema.default([]),
  id: z.string().nonempty(),
  store: z.string().nonempty(),
  item: z.string().nonempty(),
  category: GapCategorySchema,
  status: GapStatusSchema,
  startDate: DaySchema.optional(),
  endDate: DaySchema.optional(),
  quantity: z.number().int().positive().optional(),
  /** 終了報告の投稿日 */
  endedAt: DaySchema.optional(),
  /** 終了報告から作られ、開始の投稿を見ていない */
  startUnknown: z.boolean(),
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
  /** 言及した投稿の数（投稿 ID の重複を除く） */
  mentions: z.number().int().positive(),
  /** 状態ごとの言及数（同じ投稿が同じ状態で複数回載っていても 1） */
  statusCounts: GapStatusCountsSchema,
  /** 古い順。同じ投稿は 1 件にまとめ、状態は最も進んだもの。verify は再確認をした言及だけに付く */
  posts: z.array(z.object({ status: GapStatusSchema, post: PostViewSchema, verify: GapVerifySchema.optional() }))
})

export type GapEvent = z.infer<typeof GapEventSchema>

/**
 * 登録漏れ候補。強シグナルの投稿のうち D1 イベント期間に入らないものを、古い順に同じ店舗の未終了イベントと
 * 照合してまとめたもの。まとめた結果が無い（gaps を実行していない）ときは generatedAt が null で pending に全件が入る。
 */
export const GapsResponseSchema = z.object({
  generatedAt: z.iso.datetime().nullable(),
  /** 「新規」と判断された言及の再確認。行っていなければ null */
  verify: z.object({ model: z.string().nonempty(), threshold: z.number() }).nullable(),
  /** 最後の言及が新しい順 */
  events: z.array(GapEventSchema),
  /** 調べたがイベントではないと判定された投稿の数 */
  ignored: z.number().int().nonnegative(),
  /** まだ照合していない候補の投稿（古い順） */
  pending: z.array(PostViewSchema)
})

export type GapsResponse = z.infer<typeof GapsResponseSchema>

/** LLM イベント（emulate が作ったイベント）の ID。店舗キーと連番（kawasaki-12）で、URL のパスに入れても安全な文字だけ */
export const EmulatedIdSchema = z.string().regex(/^[A-Za-z0-9_-]+$/)

/** Clef による再確認の結果のうち、画面に出す項目だけ（GapVerifySchema の確率の内訳は持たない） */
export const EmulatedVerifySchema = GapVerifySchema.pick({ choice: true, probability: true, merged: true })

export type EmulatedVerify = z.infer<typeof EmulatedVerifySchema>

/** D1 の参考 URL になっている言及から集めた、対応する D1 イベント */
export const EmulatedD1Schema = z.object({ eventId: z.uuid(), title: z.string().nonempty() })

/** 一覧と詳細で共通の、LLM イベント 1 件 */
export const EmulatedEventRowSchema = z.object({
  conditions: ExtractionConditionsSchema.default([]),
  id: EmulatedIdSchema,
  store: z.string().nonempty(),
  item: z.string().nonempty(),
  category: GapCategorySchema,
  status: GapStatusSchema,
  startDate: DaySchema.optional(),
  endDate: DaySchema.optional(),
  /** 終了報告の投稿日 */
  endedAt: DaySchema.optional(),
  quantity: z.number().int().positive().optional(),
  /** 終了報告から作られ、開始の投稿を見ていない */
  startUnknown: z.boolean(),
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
  /** 統計の年別と同じ割り当て。開始日の年、無ければ最初の言及の JST 年 */
  year: z.number().int(),
  /** 言及した投稿の数。投稿 ID の重複を除き、今の分析に無い投稿（記念日より前など）は数えない */
  mentions: z.number().int().nonnegative(),
  /** 終了報告か告知の終了予定日がある（統計の「終了」と同じ判定） */
  ended: z.boolean(),
  /** 言及の投稿のうち、D1 イベントの参考 URL になっているものが指す D1 イベント。重複なし、言及の古い順 */
  d1: z.array(EmulatedD1Schema)
})

export type EmulatedEventRow = z.infer<typeof EmulatedEventRowSchema>

/** LLM イベント一覧の並べ替えの列 */
export const EMULATED_SORTS = ['firstSeen', 'lastSeen', 'mentions', 'store'] as const

/** D1 に対応があるか（matched）、無いか（none） */
export const EMULATED_D1_MATCHES = ['matched', 'none'] as const

export const EmulatedQuerySchema = z.object({
  year: z.coerce.number().int().optional(),
  store: z.string().nonempty().optional(),
  status: GapStatusSchema.optional(),
  /** 1 は終了あり、0 は終了なし */
  ended: z.enum(['0', '1']).optional(),
  d1: z.enum(EMULATED_D1_MATCHES).optional(),
  /** 配布物名の部分一致 */
  q: z.string().nonempty().optional(),
  sort: z.enum(EMULATED_SORTS).default('firstSeen'),
  /** 省略時は store が昇順、それ以外は降順 */
  order: z.enum(['asc', 'desc']).optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(500).default(100)
})

export type EmulatedQuery = z.infer<typeof EmulatedQuerySchema>

export const EmulatedResponseSchema = z.object({
  /** 絞り込み後の件数 */
  total: z.number().int().nonnegative(),
  events: z.array(EmulatedEventRowSchema),
  /** 絞り込む前の全体の内訳。年は新しい順、店舗は件数の降順（同数は店舗キーの昇順） */
  facets: z.object({
    years: z.array(z.object({ year: z.number().int(), count: z.number().int().positive() })),
    stores: z.array(z.object({ store: z.string().nonempty(), count: z.number().int().positive() }))
  }),
  /** emulate の結果ファイルの更新時刻。emulate を実行していなければ null（total は 0） */
  emulatedAt: z.iso.datetime().nullable()
})

export type EmulatedResponse = z.infer<typeof EmulatedResponseSchema>

export const EmulatedDetailResponseSchema = z.object({
  event: EmulatedEventRowSchema,
  /** 古い順。同じ投稿は 1 件にまとめ、状態は最も進んだもの。verify は再確認をした言及だけに付く */
  posts: z.array(z.object({ status: GapStatusSchema, verify: EmulatedVerifySchema.optional(), post: PostViewSchema }))
})

export type EmulatedDetailResponse = z.infer<typeof EmulatedDetailResponseSchema>
