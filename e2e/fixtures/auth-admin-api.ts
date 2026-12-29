import type { AdminBotConfigurationRequest, AdminBotStatus } from '@biccame/shared/schemas/admin-bot.dto'
import type { AdminComment } from '@biccame/shared/schemas/admin-comment.dto'
import type { Badge } from '@biccame/shared/schemas/badge.dto'
import type { EventDetail, EventRequest } from '@biccame/shared/schemas/event.dto'
import type { WebhookJob } from '@biccame/shared/schemas/webhook.dto'
import type { Page, Route } from '@playwright/test'
import dayjs from 'dayjs'
import { prepareProductionBuild } from './app-api-stub'

export { attachPageErrorGuards as attachErrorGuards } from './app-api-stub'

/** `lib/firebase.ts` の apiKey と Firebase Auth の永続化キー。 */
export const FIREBASE_AUTH_USER_KEY = 'firebase:authUser:AIzaSyDhN2ya6f5kVz_ik881-v4EX-uHX70b8Tg:[DEFAULT]'
export const EVENT_ID = '11111111-1111-4111-8111-111111111111'
export const EVENT_TITLE = '札幌店E2E限定名刺配布'
export const COMMENT_BODY = 'E2E削除対象コメント'
export const WEBHOOK_POST_ID = '1900000000000000001'
export const WEBHOOK_POST_TEXT = 'E2E受信投稿: 札幌店でアクキーを配布します'

const STAMP = '2026-10-02T00:00:00.000Z'
const USER = { uid: 'e2e-user', email: 'e2e@example.com' }

export const seedAuthenticatedFirebaseUser = async (page: Page) => {
  const persisted = {
    ...USER,
    emailVerified: true,
    isAnonymous: false,
    providerData: [],
    stsTokenManager: {
      refreshToken: 'e2e-refresh-token',
      accessToken: 'e2e-access-token',
      expirationTime: dayjs().add(1, 'day').valueOf()
    },
    appName: '[DEFAULT]'
  }
  await page.addInitScript(
    ([key, value]) => {
      // ログアウト後の再読み込みで復活しないよう、タブごとに一度だけ投入する。
      if (sessionStorage.getItem('e2e-auth-seeded')) return
      sessionStorage.setItem('e2e-auth-seeded', '1')
      localStorage.setItem(key, value)
    },
    [FIREBASE_AUTH_USER_KEY, JSON.stringify(persisted)] as const
  )
}

/** アプリのオリジン上で呼ぶ。次の読み込みから未ログインになる。 */
export const clearAuthenticatedFirebaseUser = async (page: Page) => {
  await page.evaluate((key) => localStorage.removeItem(key), FIREBASE_AUTH_USER_KEY)
}

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const STUB_TYPES: Record<string, string> = { stylesheet: 'text/css', script: 'text/javascript' }

/** 外部通信を止め、未定義の API は 404 にしてエラーガードで検出する。最初に登録すること。 */
const isolateNetwork = async (page: Page) => {
  await page.routeWebSocket(/\/api\/me\/ws$/, () => {})
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('accounts:lookup')) return json(route, { users: [{ localId: USER.uid, ...USER }] })
    if (['127.0.0.1', 'localhost'].includes(url.hostname) && url.port !== '19299') {
      if (url.pathname.startsWith('/api/')) return json(route, { message: 'unstubbed' }, 404)
      return route.fallback()
    }
    const type = route.request().resourceType()
    if (type === 'image') return route.fulfill({ contentType: 'image/png', body: Buffer.from(PIXEL, 'base64') })
    const contentType = STUB_TYPES[type]
    return route.fulfill({ contentType: contentType ? contentType : 'application/json', body: contentType ? '' : '{}' })
  })
  await prepareProductionBuild(page)
}

const seedEvent = (): EventDetail => ({
  uuid: EVENT_ID,
  category: 'limited_card',
  title: EVENT_TITLE,
  stores: ['sapporo'],
  characterIds: ['sapporo'],
  ...{ isVerified: true, isPreliminary: false, status: 'ongoing' as const, daysUntil: 0 },
  startDate: dayjs().subtract(1, 'day').toDate(),
  endDate: dayjs().add(30, 'day').toDate(),
  conditions: [{ uuid: '22222222-2222-4222-8222-222222222222', type: 'everyone' }],
  referenceUrls: [
    { uuid: '33333333-3333-4333-8333-333333333333', type: 'announce', url: 'https://example.com/announce' }
  ],
  comments: [],
  ...{ interestedCount: 0, completedCount: 0 },
  createdAt: dayjs(STAMP).toDate(),
  updatedAt: dayjs(STAMP).toDate()
})

/** 公開・管理画面が共通で読む GET。該当しなければ false。 */
const fulfillPublic = async (route: Route, path: string, events: EventDetail[]) => {
  if (route.request().method() === 'POST' && path === '/api/stats')
    return json(route, { success: true }).then(() => true)
  if (route.request().method() !== 'GET') return false
  const found = events.find((event) => path === `/api/events/${event.uuid}`)
  const bodies: Record<string, unknown> = {
    '/api/events': events,
    '/api/events/check-url': { exists: false },
    '/api/event-groups': [],
    '/api/votes': [],
    '/api/stats': { total: 1, today: 1 }
  }
  const body = found ? found : bodies[path]
  if (body === undefined) return false
  await json(route, body)
  return true
}

const badge = (code: string, category: 'store' | 'event', name: string): Badge => ({
  code,
  category,
  sub_category: category === 'store' ? 'visit' : 'event_count',
  name,
  description: `${name}のバッジ`,
  rarity: 'common',
  icon_name: 'MapPin',
  sort_order: 1,
  condition_meta: '{}',
  is_hidden: false,
  created_at: STAMP,
  updated_at: STAMP
})

// バッジ名は画面側の registry が優先されるため、同じ値にする。
export const STORE_BADGE_NAME = '札幌店'
export const EVENT_BADGE_NAME = 'イベント 1 件'
const BADGES = [
  badge('store_visit_sapporo', 'store', STORE_BADGE_NAME),
  badge('event_count_1', 'event', EVENT_BADGE_NAME)
]

export const installUserApi = async (page: Page) => {
  const state = {
    session: false,
    favorites: new Set<string>(),
    stores: new Set<string>(),
    interested: new Set<string>(),
    completed: new Set<string>()
  }
  const earned = () => [
    ...(state.stores.has('sapporo') ? [{ code: 'store_visit_sapporo', earnedAt: STAMP }] : []),
    ...(state.completed.size > 0 ? [{ code: 'event_count_1', earnedAt: STAMP }] : [])
  ]
  const events = () => [
    {
      ...seedEvent(),
      interestedCount: state.interested.size,
      completedCount: state.completed.size
    }
  ]
  await isolateNetwork(page)
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request()
      const method = request.method()
      const { pathname, searchParams } = new URL(request.url())
      if (await fulfillPublic(route, pathname, events())) return
      if (pathname === '/api/auth' || pathname === '/api/auth/logout') {
        state.session = pathname === '/api/auth'
        return json(route, { success: true })
      }
      if (pathname === '/api/badges') return json(route, { badges: BADGES })
      const personal = /^\/api\/(me|users\/me|votes)\//.test(pathname)
      if (!personal) return route.fallback()
      if (!state.session) return json(route, { message: 'unauthorized' }, 401)
      if (pathname === '/api/users/me/badges') return json(route, { earned: earned() })
      if (pathname === '/api/votes/bulk') {
        const body: { characterIds: string[] } = request.postDataJSON()
        const results = body.characterIds.map((characterId) => ({ characterId, status: 'voted' }))
        const nextVoteDate = dayjs().add(1, 'day').format('YYYY-MM-DD')
        return json(route, { success: true, results, votedCount: results.length, skippedCount: 0, nextVoteDate })
      }
      if (pathname === '/api/me/favorites') return json(route, { favorites: [...state.favorites] })
      if (pathname === '/api/me/activities') {
        const activity = { interested: [...state.interested], completed: [...state.completed] }
        return json(route, { stores: [...state.stores], events: activity })
      }
      const matched = /^\/api\/me\/(favorites|stores|events)\/([^/]+)$/.exec(pathname)
      if (!matched) return route.fallback()
      const [, kind, id] = matched
      const body: { status?: string } | null = request.postDataJSON()
      const status = body?.status ? body.status : searchParams.get('status')
      const eventSet = status === 'completed' ? state.completed : state.interested
      const sets: Record<string, Set<string>> = { favorites: state.favorites, stores: state.stores, events: eventSet }
      const target = sets[kind]
      if (method === 'DELETE') target.delete(id)
      else target.add(id)
      return json(route, { success: true, newBadges: [] })
    }
  )
  return state
}

const botStatus = (): AdminBotStatus => ({
  ...{ fetchedAt: STAMP, botConnected: true, discord: null, error: null },
  webhook: {
    configured: true,
    queueConfigured: true,
    model: 'clef',
    extractionModel: 'claude-sonnet-5-6',
    eventThreshold: 0.9,
    ignoreThreshold: 0.5,
    choiceThreshold: 0.9,
    fieldThresholds: {
      ...{ status: 0.8, category: 0.9, store: 0.7, store_confirm: 0.7, character: 0.7, character_confirm: 0.7 },
      ...{ start_date: 0.9, end_date: 0.9, quantity: 0.9, condition: 0.9, purchase_amount: 0.9, charge_amount: 0.9 }
    }
  }
})

const UNJUDGED = { candidate: null, confidence: null, model: null, questionVersion: null, answers: null, draft: null }
const UNLINKED = { eventId: null, eventTitle: null, postStatus: null, postStatusProbability: null, lastError: null }
const NOTIFIED = { attempts: 1, notificationId: null, notificationError: null, notificationAttempts: 1 }

const webhookJob = (): WebhookJob => {
  const url = `https://x.com/biccameE2E/status/${WEBHOOK_POST_ID}`
  return {
    postId: WEBHOOK_POST_ID,
    post: {
      id: WEBHOOK_POST_ID,
      createdAt: STAMP,
      screenName: 'biccameE2E',
      kind: 'original',
      text: WEBHOOK_POST_TEXT,
      url,
      media: []
    },
    sourceUrl: url,
    eventUUID: '44444444-4444-4444-8444-444444444444',
    status: 'held',
    reasons: [],
    ...UNJUDGED,
    ...UNLINKED,
    ...NOTIFIED,
    notificationStatus: 'sent',
    createdAt: STAMP,
    updatedAt: STAMP,
    judgedAt: STAMP,
    candidates: []
  }
}

const fromRequest = (base: EventDetail, body: Partial<EventRequest>): EventDetail => {
  const { startDate, endDate, endedAt, referenceUrls, shouldTweet: _shouldTweet, ...rest } = body
  return {
    ...base,
    ...rest,
    startDate: startDate ? dayjs(startDate).toDate() : base.startDate,
    endDate: endDate ? dayjs(endDate).toDate() : base.endDate,
    endedAt: endedAt ? dayjs(endedAt).toDate() : base.endedAt,
    referenceUrls: referenceUrls ? referenceUrls : base.referenceUrls
  }
}

const seedComment = (): AdminComment => ({
  id: '55555555-5555-4555-8555-555555555555',
  eventId: EVENT_ID,
  eventTitle: EVENT_TITLE,
  characterId: 'sapporo',
  body: COMMENT_BODY,
  ipAddress: '127.0.0.1',
  userId: null,
  deletedAt: null,
  createdAt: STAMP
})

export const installAdminApi = async (page: Page, { authorized }: { authorized: boolean }) => {
  const configurationRequests: { method: string; body: AdminBotConfigurationRequest }[] = []
  const webhookMutations: string[] = []
  const state = {
    failNextDelete: false,
    failNextSave: false,
    events: [seedEvent()],
    comments: [seedComment()],
    bot: botStatus(),
    configurationRequests,
    webhookMutations
  }
  await isolateNetwork(page)
  await page.route('**/cdn-cgi/access/get-identity', (route) =>
    authorized ? json(route, { email: 'admin@example.com' }) : json(route, { error: 'unauthorized' }, 401)
  )
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request()
      const method = request.method()
      const { pathname, searchParams } = new URL(request.url())
      if (await fulfillPublic(route, pathname, state.events)) return
      if (pathname === '/api/admin/events') return json(route, state.events)
      if (pathname === '/api/events' && method === 'POST') {
        const body: EventRequest = request.postDataJSON()
        const created = fromRequest(seedEvent(), body)
        state.events.push(created)
        return json(route, created)
      }
      const comment = state.comments.find((item) => pathname === `/api/events/${item.eventId}/comments/${item.id}`)
      if (comment && method === 'DELETE') {
        comment.deletedAt = STAMP
        return json(route, { message: 'deleted' })
      }
      const index = state.events.findIndex((event) => pathname === `/api/events/${event.uuid}`)
      const current = state.events[index]
      if (current && method === 'PUT') {
        const updated = fromRequest(current, request.postDataJSON())
        state.events.splice(index, 1, updated)
        return json(route, updated)
      }
      if (current && method === 'DELETE') {
        if (state.failNextDelete) {
          state.failNextDelete = false
          return json(route, { error: 'delete failed' }, 500)
        }
        state.events.splice(index, 1)
        return json(route, { success: true })
      }
      if (pathname === '/api/admin/bot/status' || pathname === '/api/admin/bot/connection')
        return json(route, state.bot)
      if (pathname === '/api/admin/bot/models')
        return json(route, {
          models: [{ id: 'claude-sonnet-5-6' }, { id: 'claude-haiku-5-5' }, { id: 'claude-opus-5-6' }]
        })
      if (pathname === '/api/admin/bot/configuration') {
        const body: AdminBotConfigurationRequest = request.postDataJSON()
        state.configurationRequests.push({ method, body })
        if (state.failNextSave) {
          state.failNextSave = false
          return json(route, { error: 'configuration_unavailable' }, 503)
        }
        const extractionModel = body.extractionModel === undefined ? state.bot.webhook.extractionModel : body.extractionModel
        const fieldThresholds = { ...state.bot.webhook.fieldThresholds, ...body.fieldThresholds }
        state.bot.webhook = {
          ...state.bot.webhook,
          ...body.thresholds,
          model: body.model,
          extractionModel,
          fieldThresholds
        }
        return json(route, {
          model: body.model,
          ...(body.extractionModel === undefined ? {} : { extractionModel }),
          thresholds: body.thresholds,
          fieldThresholds
        })
      }
      if (pathname.startsWith('/api/admin/webhook/')) {
        if (method !== 'GET') state.webhookMutations.push(pathname)
        if (pathname === '/api/admin/webhook/jobs') return json(route, { jobs: [webhookJob()], nextCursor: null })
        if (pathname === `/api/admin/webhook/jobs/${WEBHOOK_POST_ID}`) return json(route, webhookJob())
      }
      if (pathname === '/api/admin/comments') {
        const all = searchParams.get('includeDeleted') === '1'
        return json(route, { comments: state.comments.filter((item) => all || item.deletedAt === null) })
      }
      return route.fallback()
    }
  )
  return state
}
