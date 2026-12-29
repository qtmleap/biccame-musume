import { checkDiscordConnection, discordStatus, testDiscordNotification } from '@api/services/discord'
import {
  EVENT_DETECTION_FIELD_THRESHOLDS_KEY,
  EVENT_DETECTION_MODEL_KEY,
  EVENT_DETECTION_THRESHOLDS_KEY,
  EVENT_EXTRACTION_MODEL_KEY,
  webhookConfiguration
} from '@api/services/webhook-config'
import { listGatewayExtractionModels } from '@api/services/webhook-models'
import type { Bindings } from '@api/types/bindings'
import { discordDeliveryResultSchema, discordStatusSchema, discordTestRequestSchema } from '@biccame/shared/bot'
import { resolveFieldThresholds } from '@biccame/shared/event-detect/detection'
import {
  AdminBotConfigurationErrorSchema,
  AdminBotConfigurationRequestSchema,
  AdminBotConfigurationResponseSchema,
  AdminBotModelsErrorSchema,
  AdminBotModelsResponseSchema,
  AdminBotStatusSchema
} from '@biccame/shared/schemas/admin-bot.dto'
import { createRoute, OpenAPIHono } from '@hono/zod-openapi'
import dayjs from 'dayjs'

const routes = new OpenAPIHono<{ Bindings: Bindings }>()
routes.openapi(
  createRoute({
    method: 'get',
    path: '/admin/bot/status',
    responses: {
      200: {
        description: '外部APIを呼ばずに取得する秘密値を除いたBot設定',
        content: { 'application/json': { schema: AdminBotStatusSchema } }
      },
      503: {
        description: '設定ストアを利用できない',
        content: { 'application/json': { schema: AdminBotConfigurationErrorSchema } }
      }
    },
    tags: ['admin-bot']
  }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    const webhook = await webhookConfiguration(c.env).catch(() => null)
    if (webhook === null) return c.json({ error: 'configuration_unavailable' as const }, 503)
    const common = { fetchedAt: dayjs().toISOString(), webhook }
    try {
      const parsed = discordStatusSchema.safeParse(await discordStatus(c.env))
      if (!parsed.success)
        return c.json({ ...common, botConnected: false, discord: null, error: 'unexpected_response' }, 200)
      return c.json({ ...common, botConnected: true, discord: parsed.data, error: null }, 200)
    } catch {
      return c.json({ ...common, botConnected: false, discord: null, error: 'rpc_unavailable' }, 200)
    }
  }
)
routes.openapi(
  createRoute({
    method: 'get',
    path: '/admin/bot/models',
    responses: {
      200: {
        description: '接続先（LLM ゲートウェイ）が返す抽出モデルの一覧',
        content: { 'application/json': { schema: AdminBotModelsResponseSchema } }
      },
      503: {
        description: '接続先が未設定、または一覧を取得できない',
        content: { 'application/json': { schema: AdminBotModelsErrorSchema } }
      }
    },
    tags: ['admin-bot']
  }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    const result = await listGatewayExtractionModels(c.env)
    if (!result.ok) return c.json({ error: result.error }, 503)
    return c.json({ models: result.models }, 200)
  }
)
routes.openapi(
  createRoute({
    method: 'post',
    path: '/admin/bot/connection',
    responses: {
      200: {
        description: '明示操作によるDiscord接続確認',
        content: { 'application/json': { schema: AdminBotStatusSchema } }
      },
      503: {
        description: '設定ストアを利用できない',
        content: { 'application/json': { schema: AdminBotConfigurationErrorSchema } }
      }
    },
    tags: ['admin-bot']
  }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    const webhook = await webhookConfiguration(c.env).catch(() => null)
    if (webhook === null) return c.json({ error: 'configuration_unavailable' as const }, 503)
    const common = { fetchedAt: dayjs().toISOString(), webhook }
    try {
      const parsed = discordStatusSchema.safeParse(await checkDiscordConnection(c.env))
      if (!parsed.success)
        return c.json({ ...common, botConnected: false, discord: null, error: 'unexpected_response' }, 200)
      return c.json({ ...common, botConnected: true, discord: parsed.data, error: null }, 200)
    } catch {
      return c.json({ ...common, botConnected: false, discord: null, error: 'rpc_unavailable' }, 200)
    }
  }
)
routes.openapi(
  createRoute({
    method: 'post',
    path: '/admin/bot/test',
    request: { body: { required: true, content: { 'application/json': { schema: discordTestRequestSchema } } } },
    responses: {
      200: {
        description: '明示操作による Discord テスト送信結果',
        content: { 'application/json': { schema: discordDeliveryResultSchema } }
      }
    },
    tags: ['admin-bot']
  }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      const result = discordDeliveryResultSchema.safeParse(await testDiscordNotification(c.env, c.req.valid('json')))
      return c.json(
        result.success ? result.data : { status: 'unknown' as const, kind: 'delivery_unknown' as const },
        200
      )
    } catch {
      return c.json({ status: 'unknown' as const, kind: 'delivery_unknown' as const }, 200)
    }
  }
)
routes.openapi(
  createRoute({
    method: 'post',
    path: '/admin/bot/configuration',
    request: {
      body: { required: true, content: { 'application/json': { schema: AdminBotConfigurationRequestSchema } } }
    },
    responses: {
      200: {
        description: '保存した判定モデル・抽出モデル・3つのしきい値・項目別しきい値',
        content: { 'application/json': { schema: AdminBotConfigurationResponseSchema } }
      },
      503: {
        description: '設定ストアを利用できない',
        content: { 'application/json': { schema: AdminBotConfigurationErrorSchema } }
      }
    },
    tags: ['admin-bot']
  }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    const configuration = c.req.valid('json')
    try {
      // put は原子的ではない。3つのしきい値→項目別しきい値→判定モデル→抽出モデルの順に書き、どれかが失敗したら 503 を返す。
      await c.env.BICCAME_MUSUME_EVENTS.put(EVENT_DETECTION_THRESHOLDS_KEY, JSON.stringify(configuration.thresholds))
      await c.env.BICCAME_MUSUME_EVENTS.put(
        EVENT_DETECTION_FIELD_THRESHOLDS_KEY,
        JSON.stringify(configuration.fieldThresholds)
      )
      await c.env.BICCAME_MUSUME_EVENTS.put(EVENT_DETECTION_MODEL_KEY, configuration.model)
      if (configuration.extractionModel !== undefined) {
        await c.env.BICCAME_MUSUME_EVENTS.put(EVENT_EXTRACTION_MODEL_KEY, configuration.extractionModel)
      }
      // 抽出モデルを送らない古いクライアント（PWA キャッシュの strictObject 応答検証）には extractionModel を返さず、保存済みの値も変えない。
      // 古いクライアントが 8 項目で保存したときも、足りない項目は既定値にして返す（次に状態を読んだときと同じ値）。
      return c.json(
        {
          model: configuration.model,
          ...(configuration.extractionModel === undefined ? {} : { extractionModel: configuration.extractionModel }),
          thresholds: configuration.thresholds,
          fieldThresholds: resolveFieldThresholds(
            configuration.thresholds.choiceThreshold,
            configuration.fieldThresholds
          )
        },
        200
      )
    } catch {
      return c.json({ error: 'configuration_unavailable' as const }, 503)
    }
  }
)
export default routes
