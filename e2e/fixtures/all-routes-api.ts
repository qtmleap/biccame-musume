import { AdminTwitterStatusResponseSchema } from '@biccame/shared/schemas/admin-twitter.dto'
import { AdminBadgeRankingResponseSchema, GetBadgesResponseSchema } from '@biccame/shared/schemas/badge.dto'
import { EventGroupDetailSchema, EventGroupSchema } from '@biccame/shared/schemas/event-group.dto'
import { AdminUserListResponseSchemaForClient } from '@biccame/shared/schemas/user.dto'
import type { Page, Route } from '@playwright/test'
import type { z } from 'zod'
import { installAdminApi } from './auth-admin-api'

/** 全ルート検証で画面に出たことを確かめる、管理画面用フィクスチャの文言と ID。 */
export const ADMIN_GROUP_ID = '66666666-6666-4666-8666-666666666666'
export const ADMIN_GROUP_TITLE = 'E2E管理イベントグループ'
export const ADMIN_USER_NAME = 'E2E登録ユーザー'
export const ADMIN_RANKER_NAME = 'E2Eランキング利用者'
export const ADMIN_BADGE_NAME = 'E2E管理バッジ'
export const TWITTER_NAME = 'E2E投稿アカウント'

const STAMP = '2026-10-02T00:00:00.000Z'

/** 応答は実行時スキーマを通し、契約とずれたフィクスチャをテスト失敗にする。 */
const valid = <S extends z.ZodType>(schema: S, body: z.input<S>) => {
  const result = schema.safeParse(body)
  if (!result.success) throw new Error(`Invalid all-routes fixture: ${result.error.message}`)
  return result.data
}

const group = {
  uuid: ADMIN_GROUP_ID,
  title: ADMIN_GROUP_TITLE,
  description: '全ルート検証用のグループ',
  startDate: STAMP,
  endDate: '2026-11-30T00:00:00.000Z',
  sortOrder: 0,
  eventCount: 0,
  createdAt: STAMP,
  updatedAt: STAMP
}

const adminBodies = (): Record<string, unknown> => ({
  '/api/event-groups': valid(EventGroupSchema.array(), [group]),
  [`/api/admin/event-groups/${ADMIN_GROUP_ID}`]: valid(EventGroupDetailSchema, { ...group, events: [] }),
  '/api/admin/users': valid(AdminUserListResponseSchemaForClient, {
    users: [{ id: 'e2e-user', displayName: ADMIN_USER_NAME, thumbnailURL: null, createdAt: STAMP }]
  }),
  '/api/admin/twitter/status': valid(AdminTwitterStatusResponseSchema, {
    ok: true,
    account: {
      restId: '1',
      screenName: 'biccameE2E',
      name: TWITTER_NAME,
      followersCount: 10,
      friendsCount: 2,
      statusesCount: 30,
      favouritesCount: 4,
      listedCount: 1,
      mediaCount: 5,
      createdAt: 'Fri Oct 02 00:00:00 +0000 2020',
      profileImageUrl: 'https://pbs.twimg.com/profile_images/e2e.png',
      profileBannerUrl: null,
      description: 'E2E'
    },
    error: null,
    fetchedAt: STAMP
  }),
  '/api/admin/badges': valid(GetBadgesResponseSchema, {
    badges: [
      {
        code: 'e2e_admin_badge',
        category: 'store',
        sub_category: 'visit',
        name: ADMIN_BADGE_NAME,
        description: ADMIN_BADGE_NAME,
        rarity: 'common',
        icon_name: 'MapPin',
        sort_order: 1,
        condition_meta: '{}',
        is_hidden: false,
        created_at: STAMP,
        updated_at: STAMP,
        earned_count: 1
      }
    ]
  }),
  '/api/admin/badges/leaderboard': valid(AdminBadgeRankingResponseSchema, {
    total: 1,
    entries: [
      {
        rank: 1,
        uid: 'e2e-user',
        displayName: ADMIN_RANKER_NAME,
        createdAt: STAMP,
        earnedCount: 1,
        lastEarnedAt: STAMP,
        rarityBreakdown: { common: 1, rare: 0, epic: 0, legendary: 0, mythic: 0 }
      }
    ]
  })
})

/**
 * 既存の管理画面スタブに、残りの管理画面の API を重ねる。
 * 後に登録した route が優先されるため、ここで扱わない通信は installAdminApi に任せる。
 */
export const installAllAdminRoutesApi = async (page: Page) => {
  const api = await installAdminApi(page, { authorized: true })
  const state = {
    identityRequests: 0,
    /** 開発サーバー専用のビューワ API への呼び出し。本番ビルドでは 1 件も発生しない。 */
    unhandled: [] as string[]
  }
  const events = () => api.events
  await page.route('**/cdn-cgi/access/get-identity', (route) => {
    state.identityRequests += 1
    return route.fallback()
  })
  const bodies = adminBodies()
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route: Route) => {
      const { pathname } = new URL(route.request().url())
      if (route.request().method() !== 'GET') return route.fallback()
      if (pathname === '/api/admin/webhook-events') return route.fulfill({ json: events() })
      const body = bodies[pathname]
      return body === undefined ? route.fallback() : route.fulfill({ json: body })
    }
  )
  await page.route(
    (url) => url.pathname.startsWith('/__event-detect/'),
    (route) => {
      state.unhandled.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
      return route.fulfill({ status: 501, json: { error: 'Not stubbed' } })
    }
  )
  return state
}
