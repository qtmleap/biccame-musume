import { limitBody } from '@api/middleware/body-limit'
import { ipCheck } from '@api/middleware/ip-check'
import type { Bindings, Variables } from '@api/types/bindings'
import {
  PageViewQuerySchema,
  PageViewStatsSchema,
  TrackPageViewResponseSchema,
  TrackPageViewSchema
} from '@biccame/shared/schemas/stats.dto'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone'
import utc from 'dayjs/plugin/utc'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'

dayjs.extend(utc)
dayjs.extend(timezone)

const MAX_BODY_BYTES = 2048
const ErrorSchema = z.object({ message: z.string().nonempty() })

const routes = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>()

/** ipCheck で検証した IP ごとに記録回数を制限する */
const rateLimiter = createMiddleware<{ Bindings: Bindings; Variables: Variables }>(async (c, next) => {
  const { success } = await c.env.RATE_LIMITER.limit({ key: `stats:${c.get('CLIENT_IP')}` })
  if (!success) {
    throw new HTTPException(429, { message: 'リクエストが多すぎます。時間をおいて再度お試しください。' })
  }
  await next()
})

/**
 * 今日の日付を取得（JST）
 */
const getTodayKey = (): string => {
  return dayjs().tz('Asia/Tokyo').format('YYYY-MM-DD')
}

/**
 * IP + UA を SHA-256 でハッシュし、本日のユニークユーザー集計用キーに使う。
 * 先頭 16 文字 (64 bit) で 1 日 10 万ユニーク程度の衝突は無視できる。
 */
const computeUserKey = async (ip: string, userAgent: string): Promise<string> => {
  const data = new TextEncoder().encode(`${ip}\n${userAgent}`)
  const buffer = await crypto.subtle.digest('SHA-256', data)
  const hex = Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return hex.slice(0, 16)
}

/**
 * ページビュー統計取得
 * GET /api/stats
 */
routes.openapi(
  createRoute({
    method: 'get',
    path: '/',
    request: {
      query: PageViewQuerySchema
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: PageViewStatsSchema
          }
        },
        description: 'ページビュー統計取得成功'
      }
    }
  }),
  async (c) => {
    const { path } = c.req.valid('query')
    const dateKey = getTodayKey()
    const stub = c.env.STATS.get(c.env.STATS.idFromName('global'))

    if (path) {
      const [pathCount, snap] = await Promise.all([stub.getPathCount({ path }), stub.snapshot({ dateKey })])
      return c.json({ total: pathCount, today: snap.today })
    }

    const snap = await stub.snapshot({ dateKey })
    return c.json({ total: snap.total, today: snap.today })
  }
)

/**
 * ページビュー記録
 * POST /api/stats
 */
routes.openapi(
  createRoute({
    method: 'post',
    path: '/',
    middleware: [ipCheck, rateLimiter, limitBody(MAX_BODY_BYTES)] as const,
    request: {
      body: {
        // 必須にしないと、Content-Type の無いリクエストで本文の検証が省略される。
        required: true,
        content: {
          'application/json': {
            schema: TrackPageViewSchema
          }
        }
      }
    },
    responses: {
      200: {
        content: {
          'application/json': {
            schema: TrackPageViewResponseSchema
          }
        },
        description: 'ページビュー記録成功'
      },
      403: { content: { 'application/json': { schema: ErrorSchema } }, description: 'クライアントIPを確認できない' },
      413: { content: { 'application/json': { schema: ErrorSchema } }, description: '本文が上限を超過' },
      429: { content: { 'application/json': { schema: ErrorSchema } }, description: 'レート制限エラー' }
    }
  }),
  async (c) => {
    const { path } = c.req.valid('json')
    const userAgent = c.req.header('User-Agent')
    const userKey = await computeUserKey(c.get('CLIENT_IP'), userAgent === undefined ? 'unknown' : userAgent)
    const dateKey = getTodayKey()
    const stub = c.env.STATS.get(c.env.STATS.idFromName('global'))
    await stub.increment({ path, dateKey, userKey })

    return c.json({ success: true }, 200)
  }
)

export default routes
