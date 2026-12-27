import { z } from 'zod'

// ビューワの投稿・イベント・アカウントの API の形と、ラベル・絞り込みの列挙。

/** bun dev（vite）のミドルウェアが API を配信するパス。アプリの /api と重ならないようにする */
export const VIEWER_BASE = '/__event-detect'

export const LabelSchema = z.object({
  /** 配布イベントに関する投稿か */
  verdict: z.enum(['event', 'not_event', 'unsure']),
  type: z.enum(['announce', 'start', 'ongoing', 'end']).optional(),
  note: z.string().nonempty().max(500).optional(),
  updatedAt: z.iso.datetime()
})

export type Label = z.infer<typeof LabelSchema>

export type Labels = Record<string, Label>

export const LabelRequestSchema = LabelSchema.omit({ updatedAt: true })

export type LabelRequest = z.infer<typeof LabelRequestSchema>

export const LabelResponseSchema = z.object({ label: LabelSchema.nullable() })

export const ReferenceTypeSchema = z.enum(['announce', 'start', 'end'])
export const KeywordGroupSchema = z.enum(['item', 'give', 'condition', 'end', 'start'])
export const DropReasonSchema = z.enum([
  'retweet',
  'reply_to_other',
  'non_store_account',
  'no_keyword',
  'excluded_keyword'
])
export const ExcludeGroupSchema = z.enum(['sales', 'games', 'appliances', 'promotion'])

/** 確率のヒストグラムの区間数（0.1 刻み。最後の区間は 1.0 を含む）。チャートの区間番号 bin は 0 以上この値未満 */
export const PROBABILITY_BIN_COUNT = 10

export const PostViewSchema = z.object({
  id: z.string().nonempty(),
  createdAt: z.iso.datetime(),
  screenName: z.string().nonempty(),
  kind: z.enum(['original', 'retweet', 'quote', 'reply']),
  text: z.string().nonempty(),
  url: z.url(),
  replyTo: z.object({ id: z.string().nonempty(), screenName: z.string().nonempty() }).optional(),
  quoted: z
    .object({
      id: z.string().nonempty(),
      screenName: z.string().nonempty().optional(),
      text: z.string().nonempty().optional()
    })
    .optional(),
  media: z.array(z.url()),
  reason: DropReasonSchema.optional(),
  hits: z.array(z.object({ keyword: z.string().nonempty(), group: KeywordGroupSchema })),
  excludeHits: z.array(z.object({ keyword: z.string().nonempty(), group: ExcludeGroupSchema })),
  rescueHits: z.array(z.string().nonempty()),
  strong: z.boolean(),
  gold: z.array(z.object({ eventId: z.uuid(), type: ReferenceTypeSchema, title: z.string().nonempty() })),
  cluster: z.object({ id: z.string().nonempty(), size: z.number().int().positive() }),
  nearbyEvents: z.number().int().nonnegative(),
  label: LabelSchema.optional(),
  /** LLM の is_event 確率。判定のキャッシュにある投稿だけ持つ */
  llm: z.number().min(0).max(1).optional(),
  /** Clef の確率。判定のキャッシュにある投稿だけ持つ */
  clef: z.number().min(0).max(1).optional()
})

export type PostView = z.infer<typeof PostViewSchema>

export const POST_SCOPES = ['passed', 'dropped', 'all', 'gold', 'gold_dropped', 'unlabeled', 'strong'] as const

/** 確率の判定の種類。投稿の絞り込み（judge）に使う */
export const POST_JUDGES = ['llm', 'clef'] as const

export const PostQuerySchema = z.object({
  scope: z.enum(POST_SCOPES).default('passed'),
  account: z.string().nonempty().optional(),
  reason: DropReasonSchema.optional(),
  q: z.string().nonempty().optional(),
  from: z.iso.date().optional(),
  until: z.iso.date().optional(),
  dedup: z.enum(['0', '1']).default('0'),
  /**
   * 確率のヒストグラムの区間での絞り込み。judge と bin が両方あるときだけ効く（片方だけなら絞り込まない）。
   * チャートと同じく、イベント候補（除外されていない投稿）のうち judge の判定があり、確率が区間 bin に入る投稿に限り、確率の降順に並べる
   */
  judge: z.enum(POST_JUDGES).optional(),
  bin: z.coerce
    .number()
    .int()
    .min(0)
    .max(PROBABILITY_BIN_COUNT - 1)
    .optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(500).default(100)
})

export type PostQuery = z.infer<typeof PostQuerySchema>

export const PostsResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  posts: z.array(PostViewSchema)
})

export const EventViewSchema = z.object({
  uuid: z.uuid(),
  title: z.string().nonempty(),
  category: z.string().nonempty(),
  stores: z.array(z.string().nonempty()),
  startDate: z.iso.datetime(),
  endDate: z.iso.datetime().optional(),
  endedAt: z.iso.datetime().optional(),
  refs: z.object({
    announce: z.number().int().nonnegative(),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative()
  }),
  archived: z.number().int().nonnegative(),
  related: z.number().int().nonnegative(),
  endCandidate: z.boolean()
})

export type EventView = z.infer<typeof EventViewSchema>

export const EventsResponseSchema = z.object({ events: z.array(EventViewSchema) })

export const EventDetailResponseSchema = z.object({
  event: EventViewSchema.extend({
    referenceUrls: z.array(z.object({ type: ReferenceTypeSchema, url: z.url(), archived: z.boolean() }))
  }),
  posts: z.array(PostViewSchema)
})

export const AccountsResponseSchema = z.object({
  accounts: z.array(
    z.object({
      screenName: z.string().nonempty(),
      stores: z.array(z.string().nonempty()),
      total: z.number().int().nonnegative(),
      passed: z.number().int().nonnegative(),
      gold: z.number().int().nonnegative()
    })
  )
})
