import {
  type AnthropicFetcher,
  anthropicModelsUrl,
  fetchAnthropic,
  isAllowedAnthropicBaseUrl,
  resolveAnthropicCredentials
} from '@api/lib/anthropic-fetch'
import type { Bindings } from '@api/types/bindings'
import type { AdminBotModel } from '@biccame/shared/schemas/admin-bot.dto'
import { ExtractionModelSchema } from '@biccame/shared/schemas/webhook.dto'
import { z } from 'zod'

const MODELS_TIMEOUT_MS = 10_000
const MAX_MODELS = 200

// 一覧の形は接続先で違う（Anthropic と OpenAI 互換は data、一部のゲートウェイは models）。要素は 1 件ずつ検査する。
const ModelListSchema = z.union([
  z.object({ data: z.array(z.unknown()) }).transform((value) => value.data),
  z.object({ models: z.array(z.unknown()) }).transform((value) => value.models)
])
// 表示名はどちらのキーも無いことがあり、形が不正でもモデル自体は候補に残す。
const ModelEntrySchema = z.object({
  id: ExtractionModelSchema,
  display_name: z.unknown().optional(),
  name: z.unknown().optional()
})
const ModelNameSchema = z.string().trim().nonempty()

export type GatewayExtractionModels =
  | { ok: true; models: AdminBotModel[] }
  | { ok: false; error: 'models_not_configured' | 'models_unavailable' }

/** 表示名は display_name、name の順に使う。空、または ID と同じなら付けない。 */
const toModel = (entry: z.infer<typeof ModelEntrySchema>): AdminBotModel => {
  const displayName = [entry.display_name, entry.name]
    .map((value) => ModelNameSchema.safeParse(value))
    .find((result) => result.success)?.data
  return displayName === undefined || displayName === entry.id ? { id: entry.id } : { id: entry.id, displayName }
}

/** 保存できない形式の ID を除き、重複は先に出たものを残す。接続先の順序を保つ。 */
const toModels = (entries: unknown[]): AdminBotModel[] => {
  const models = new Map<string, AdminBotModel>()
  for (const entry of entries) {
    if (models.size >= MAX_MODELS) break
    const parsed = ModelEntrySchema.safeParse(entry)
    if (parsed.success && !models.has(parsed.data.id)) models.set(parsed.data.id, toModel(parsed.data))
  }
  return [...models.values()]
}

const unavailable = (): GatewayExtractionModels => {
  // 接続先・トークン・応答本文を含み得る例外は出さず、固定の文だけを残す
  console.warn('[webhook-models] model list is unavailable')
  return { ok: false, error: 'models_unavailable' }
}

/** 抽出に使う接続先（LLM ゲートウェイ）から、選べるモデルの一覧を取得する。失敗しても例外にしない。 */
export const listGatewayExtractionModels = async (
  env: Pick<Bindings, 'ANTHROPIC_BASE_URL' | 'ANTHROPIC_AUTH_TOKEN' | 'ENVIRONMENT'>,
  fetcher: AnthropicFetcher = (url, init) => fetch(url, init)
): Promise<GatewayExtractionModels> => {
  const credentials = await resolveAnthropicCredentials(env)
  // 許可しない接続先は未設定と同じ扱いにし、トークンを送らない
  if (credentials === undefined || !isAllowedAnthropicBaseUrl(credentials.baseUrl, env.ENVIRONMENT))
    return { ok: false, error: 'models_not_configured' as const }
  const { baseUrl, token } = credentials
  try {
    const response = await fetchAnthropic(fetcher, anthropicModelsUrl(baseUrl), {
      method: 'GET',
      headers: {
        'anthropic-version': '2023-06-01',
        Authorization: `Bearer ${token}`,
        'x-api-key': token
      },
      signal: AbortSignal.timeout(MODELS_TIMEOUT_MS)
    })
    if (!response.ok) return unavailable()
    const list = ModelListSchema.safeParse(await response.json())
    return list.success ? { ok: true, models: toModels(list.data) } : unavailable()
  } catch {
    return unavailable()
  }
}
