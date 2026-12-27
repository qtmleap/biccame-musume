import { getPrisma } from '@api/db/prisma'
import { isAllowedOrigin } from '@api/lib/allowed-origin'
import { getToken, verifyToken } from '@api/lib/token'
import { evaluateOnEventComplete, evaluateOnVisit } from '@api/services/badge/index'
import { pushEarnedBadges } from '@api/services/badge-push'
import { getEvent } from '@api/services/event-service'
import {
  deleteUserEvent,
  deleteUserStore,
  getUserActivity,
  getUserEvents,
  getUserStores,
  updateUserEvent,
  updateUserStore
} from '@api/services/me-service'
import type { Bindings, Variables } from '@api/types/bindings'
import {
  EventDeleteQuerySchema,
  EventIdParamSchema,
  EventsQuerySchema,
  EventsResponseSchema,
  StoreKeyParamSchema,
  StoresQuerySchema,
  StoresResponseSchema,
  SuccessResponseSchema,
  UpdateEventResponseSchema,
  UpdateEventStatusSchema,
  UpdateStoreResponseSchema,
  UpdateStoreStatusSchema,
  UserActivityResponseSchema
} from '@biccame/shared/schemas/activity.dto'
import type { StoreKey } from '@biccame/shared/schemas/store.dto'
import { createRoute, OpenAPIHono } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'

const routes = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>()

// ===== ユーザーアクティビティ全体 =====

routes.openapi(
  createRoute({
    method: 'get',
    path: '/me/activities',
    middleware: [verifyToken],
    responses: {
      200: {
        content: {
          'application/json': {
            schema: UserActivityResponseSchema
          }
        },
        description: 'ユーザーアクティビティ取得成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const activity = await getUserActivity(c.env, uid)
    return c.json(activity)
  }
)

// ===== 訪問済み店舗 =====

routes.openapi(
  createRoute({
    method: 'get',
    path: '/me/stores',
    request: {
      query: StoresQuerySchema
    },
    middleware: [verifyToken],
    responses: {
      200: {
        content: {
          'application/json': {
            schema: StoresResponseSchema
          }
        },
        description: '店舗一覧取得成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { status } = c.req.valid('query')
    const stores = await getUserStores(c.env, uid, status)
    return c.json({ stores })
  }
)

routes.openapi(
  createRoute({
    method: 'put',
    path: '/me/stores/:storeKey',
    middleware: [verifyToken],
    request: {
      params: StoreKeyParamSchema,
      body: {
        content: {
          'application/json': {
            schema: UpdateStoreStatusSchema
          }
        }
      }
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: UpdateStoreResponseSchema
          }
        },
        description: '店舗ステータス更新成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { storeKey } = c.req.valid('param')
    const { status } = c.req.valid('json')
    await updateUserStore(c.env, uid, storeKey, status)

    // バッジ評価は waitUntil でバックグラウンド実行、レスポンスは即返す
    if (status === 'visited') {
      c.executionCtx.waitUntil(
        evaluateOnVisit({ env: c.env, prisma: getPrisma(c.env), userId: uid }, storeKey as StoreKey).then((badges) =>
          pushEarnedBadges(c.env, uid, badges)
        )
      )
    }

    return c.json({ success: true, newBadges: [] })
  }
)

routes.openapi(
  createRoute({
    method: 'delete',
    path: '/me/stores/:storeKey',
    middleware: [verifyToken],
    request: {
      params: StoreKeyParamSchema
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: SuccessResponseSchema
          }
        },
        description: '店舗を削除成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { storeKey } = c.req.valid('param')
    await deleteUserStore(c.env, uid, storeKey)
    return c.json({ success: true })
  }
)

// ===== イベント（統合） =====

routes.openapi(
  createRoute({
    method: 'get',
    path: '/me/events',
    middleware: [verifyToken],
    request: {
      query: EventsQuerySchema
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: EventsResponseSchema
          }
        },
        description: 'イベント一覧取得成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { status } = c.req.valid('query')
    const events = await getUserEvents(c.env, uid, status)
    return c.json({ events })
  }
)

routes.openapi(
  createRoute({
    method: 'put',
    path: '/me/events/:eventId',
    middleware: [verifyToken],
    request: {
      params: EventIdParamSchema,
      body: {
        content: {
          'application/json': {
            schema: UpdateEventStatusSchema
          }
        }
      }
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: UpdateEventResponseSchema
          }
        },
        description: 'イベントステータス更新成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { eventId } = c.req.valid('param')
    const { status } = c.req.valid('json')

    // 開催前イベントの達成登録を禁止
    if (status === 'completed') {
      const event = await getEvent(c.env, eventId)
      if (event.status === 'upcoming') {
        throw new HTTPException(400, { message: 'Cannot mark upcoming event as completed' })
      }
    }

    await updateUserEvent(c.env, uid, eventId, status)

    // バッジ評価は waitUntil でバックグラウンド実行、レスポンスは即返す
    if (status === 'completed') {
      c.executionCtx.waitUntil(
        evaluateOnEventComplete({ env: c.env, prisma: getPrisma(c.env), userId: uid }, eventId).then((badges) =>
          pushEarnedBadges(c.env, uid, badges)
        )
      )
    }

    return c.json({ success: true, newBadges: [] })
  }
)

routes.openapi(
  createRoute({
    method: 'delete',
    path: '/me/events/:eventId',
    middleware: [verifyToken],
    request: {
      params: EventIdParamSchema,
      query: EventDeleteQuerySchema
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: SuccessResponseSchema
          }
        },
        description: 'イベント削除成功'
      }
    },
    tags: ['activities']
  }),
  async (c) => {
    const uid = getToken(c)
    const { eventId } = c.req.valid('param')
    const { status } = c.req.valid('query')
    await deleteUserEvent(c.env, uid, eventId, status)
    return c.json({ success: true })
  }
)

// ===== WebSocket: バッジ獲得などの push 通知 =====
//
// OpenAPI スキーマには載せない素の Hono ルート。 verifyToken は Cookie の
// session JWT を見るので、 ブラウザの `new WebSocket(...)` が同一オリジンで
// 送る Cookie がそのまま使える。 UserPushDO に upgrade request を委譲する。
// WebSocket の接続要求は GET で CORS も効かないため、CSRF ミドルウェアでは守れない。
// 他サイトから Cookie 付きで接続されないよう、ここで Origin を検証する。
// ローカルは Tailscale 経由など任意のホスト名で開くため対象外とする。
const checkWebSocketOrigin = createMiddleware<{ Bindings: Bindings; Variables: Variables }>(async (c, next) => {
  if (c.env.ENVIRONMENT !== 'local' && !isAllowedOrigin(c.req.header('Origin'), c.env)) {
    throw new HTTPException(403, { message: 'Forbidden' })
  }
  await next()
})

routes.get('/me/ws', checkWebSocketOrigin, verifyToken, async (c) => {
  const uid = getToken(c)
  const upgrade = c.req.header('Upgrade')
  if (upgrade?.toLowerCase() !== 'websocket') {
    throw new HTTPException(426, { message: 'Expected Upgrade: websocket' })
  }
  const stub = c.env.USER_PUSH.get(c.env.USER_PUSH.idFromName(uid))
  return stub.fetch(c.req.raw)
})

export default routes
