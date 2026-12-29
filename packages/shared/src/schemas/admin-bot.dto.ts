import { discordStatusSchema } from '@biccame/shared/bot'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { FieldThresholdsSchema, StoredFieldThresholdsSchema } from '@biccame/shared/event-detect/detection'
import { ExtractionModelSchema, WebhookConfigurationSchema } from '@biccame/shared/schemas/webhook.dto'
import { z } from 'zod'

export const AdminBotStatusSchema = z.object({
  fetchedAt: z.iso.datetime(),
  botConnected: z.boolean(),
  discord: discordStatusSchema.nullable(),
  webhook: WebhookConfigurationSchema,
  error: z.string().nonempty().nullable()
})
export type AdminBotStatus = z.infer<typeof AdminBotStatusSchema>

/**
 * 判定の3つのしきい値（イベント判定の登録・必須項目の選択・対象外）。保存・API の形で、余分なキーは不正。
 * 対象外（ignoreThreshold）は 0 を許し、登録（eventThreshold）より小さくなければならない。環境変数の仕様と同じ規則。
 */
export const EventThresholdsSchema = z
  .strictObject({
    eventThreshold: z.number().positive().max(1),
    ignoreThreshold: z.number().min(0).max(1),
    choiceThreshold: z.number().positive().max(1)
  })
  .refine((value) => value.ignoreThreshold < value.eventThreshold, {
    path: ['ignoreThreshold'],
    message: 'ignoreThreshold must be lower than eventThreshold'
  })
export type EventThresholds = z.infer<typeof EventThresholdsSchema>

// リクエストは旧 8 項目を必須、後から足した 4 項目（store_confirm・character・character_confirm・charge_amount）を任意にする。
// 8 キーだけで保存する古いクライアント（PWA のキャッシュ）のリクエストを 400 にしないため。レスポンス（状態）は常に全項目を返す。
export const AdminBotConfigurationRequestSchema = z.strictObject({
  model: ClefModelSchema,
  // 抽出モデルを知らない古いクライアント（PWA のキャッシュ）は送らない。省略時は保存済みの値を変えない。
  extractionModel: ExtractionModelSchema.optional(),
  thresholds: EventThresholdsSchema,
  fieldThresholds: StoredFieldThresholdsSchema
})
export const AdminBotConfigurationResponseSchema = z.strictObject({
  model: ClefModelSchema,
  extractionModel: ExtractionModelSchema.optional(),
  thresholds: EventThresholdsSchema,
  fieldThresholds: FieldThresholdsSchema
})
export const AdminBotConfigurationErrorSchema = z.strictObject({ error: z.literal('configuration_unavailable') })
export type AdminBotConfigurationRequest = z.infer<typeof AdminBotConfigurationRequestSchema>

/** 抽出モデルの候補。接続先（LLM ゲートウェイ）の一覧から、保存できる形式の ID だけを返す。 */
export const AdminBotModelSchema = z.strictObject({
  id: ExtractionModelSchema,
  displayName: z.string().nonempty().optional()
})
export type AdminBotModel = z.infer<typeof AdminBotModelSchema>
export const AdminBotModelsResponseSchema = z.strictObject({
  models: z.array(AdminBotModelSchema)
})
export type AdminBotModelsResponse = z.infer<typeof AdminBotModelsResponseSchema>
export const AdminBotModelsErrorSchema = z.strictObject({
  error: z.enum(['models_not_configured', 'models_unavailable'])
})
