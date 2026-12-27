import { randomUUID } from 'node:crypto'
import {
  type CommentResponse,
  CommentResponseSchema,
  CreateCommentRequestSchema,
  ListCommentsResponseSchema
} from '@biccame/shared/schemas/comment.dto'
import { type Event, EventDetailSchema, EventSchema } from '@biccame/shared/schemas/event.dto'
import { EventGroupDetailSchema, EventGroupSchema } from '@biccame/shared/schemas/event-group.dto'
import { type Leg, RouteRequestSchema, RouteResponseSchema } from '@biccame/shared/schemas/route.dto'
import {
  PageViewStatsSchema,
  TrackPageViewResponseSchema,
  TrackPageViewSchema
} from '@biccame/shared/schemas/stats.dto'
import {
  BulkVoteRequestSchema,
  BulkVoteResponseSchema,
  VoteCountListSchema,
  VoteResponseSchema
} from '@biccame/shared/schemas/vote.dto'
import { expect, type Page, type Request, type Route } from '@playwright/test'
import type { z } from 'zod'

/** ブラウザの時計とスタブの日付計算で共有する基準時刻（JST 2026-10-15 正午）。 */
export const FIXED_NOW = '2026-10-15T03:00:00.000Z'
const NEXT_VOTE_DATE = '2026-10-16'

export const GROUP_ID = '3f2b8c1e-5d4a-4e6f-8a7b-1c2d3e4f5a6b'
export const EVENT_IDS = {
  sapporo: '7d9f1c2a-3b4e-4f5a-9c6d-8e7f6a5b4c3d',
  akiba: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  hiroshima: '9c8b7a6d-5e4f-4d3c-ab2a-1f0e9d8c7b6a'
} as const

type EventSeed = Pick<Event, 'uuid' | 'category' | 'title' | 'stores' | 'characterIds' | 'status' | 'daysUntil'> &
  Record<'startDate' | 'endDate', string> & { groupId?: string }

/** 共通項目を補い、スキーマで検証してから返す。status と daysUntil は FIXED_NOW 時点の値。 */
const buildEvent = (seed: EventSeed): Event => {
  const result = EventSchema.safeParse({
    ...seed,
    limitedQuantity: 100,
    conditions: [{ uuid: 'c0a80101-0000-4000-8000-000000000001', type: 'purchase', purchaseAmount: 3000 }],
    isVerified: true,
    isPreliminary: false,
    interestedCount: 3,
    completedCount: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z'
  })
  if (!result.success) throw new Error(`Invalid event fixture: ${result.error.message}`)
  return result.data
}

const seedEvents = (): Event[] => [
  buildEvent({
    uuid: EVENT_IDS.sapporo,
    category: 'limited_card',
    title: 'さっぽろたん雪まつり限定名刺',
    stores: ['sapporo'],
    characterIds: ['sapporo'],
    startDate: '2026-10-10T00:00:00.000Z',
    endDate: '2026-10-20T00:00:00.000Z',
    status: 'ongoing',
    daysUntil: 5,
    groupId: GROUP_ID
  }),
  buildEvent({
    uuid: EVENT_IDS.akiba,
    category: 'ackey',
    title: 'アキバたんアクキー配布',
    stores: ['akiba'],
    characterIds: ['akiba'],
    startDate: '2026-10-18T00:00:00.000Z',
    endDate: '2026-10-31T00:00:00.000Z',
    status: 'upcoming',
    daysUntil: 3,
    groupId: GROUP_ID
  }),
  buildEvent({
    uuid: EVENT_IDS.hiroshima,
    category: 'acsta',
    title: '広島たんアクスタ配布',
    stores: ['hiroshima'],
    characterIds: ['hiroshima'],
    startDate: '2026-10-05T00:00:00.000Z',
    endDate: '2026-10-25T00:00:00.000Z',
    status: 'ongoing',
    daysUntil: 10
  })
]

const GROUP = {
  uuid: GROUP_ID,
  title: '秋のビッカメ娘スタンプラリー',
  description: '対象店舗を巡って限定名刺とアクキーを集めよう',
  startDate: '2026-10-01T00:00:00.000Z',
  endDate: '2026-11-30T00:00:00.000Z',
  sortOrder: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z'
}

export type AppApiState = {
  readonly events: Event[]
  readonly comments: Map<string, CommentResponse[]>
  readonly votes: Map<string, number>
  readonly votedToday: Set<string>
  readonly pageViews: string[]
  /** スタブが知らない API。空でなければアプリと契約がずれている。 */
  readonly unhandled: string[]
  /** true にすると次のコメント投稿を一度だけ 500 にする。 */
  failNextCommentPost: boolean
  /** true にすると次のイベント一覧取得を一度だけ 500 にする。 */
  failNextEventsList: boolean
  /** true の間は API 通信をすべて切断する。context.setOffline はスタブの応答までは止めない。 */
  offline: boolean
}

export type AppApiOptions = Partial<Pick<AppApiState, 'failNextCommentPost' | 'failNextEventsList'>> & {
  preserveServiceWorker?: boolean
}

/** 応答は必ず実行時スキーマを通し、契約とずれたフィクスチャをテスト失敗にする。 */
const reply = async <S extends z.ZodType>(route: Route, schema: S, body: z.input<S>, status = 200) => {
  const result = schema.safeParse(body)
  if (!result.success) throw new Error(`Stub response mismatch for ${route.request().url()}: ${result.error.message}`)
  await route.fulfill({ status, json: result.data })
}

const replyError = (route: Route, status: number, message: string) => route.fulfill({ status, json: { message } })

/** リクエスト本文も本番と同じスキーマで検証する。 */
const readBody = <S extends z.ZodType>(request: Request, schema: S): z.output<S> => {
  const result = schema.safeParse(request.postDataJSON())
  if (!result.success) throw new Error(`Invalid request body for ${request.url()}: ${result.error.message}`)
  return result.data
}

const commentsOf = (state: AppApiState, uuid: string): CommentResponse[] => {
  const comments = state.comments.get(uuid)
  return comments ? comments : []
}

/** 投票できたときだけ票数を増やし、同日の二重投票は skipped にする。 */
const castVote = (state: AppApiState, characterId: string): 'voted' | 'skipped' => {
  if (state.votedToday.has(characterId)) return 'skipped'
  const current = state.votes.get(characterId)
  state.votedToday.add(characterId)
  state.votes.set(characterId, current === undefined ? 1 : current + 1)
  return 'voted'
}

const buildLeg = (leg: Leg) => ({
  ...leg,
  routes: [{ operator: 'JR西日本', line: '山陽新幹線', from: leg.fromStation, to: leg.toStation, duration: 40 }],
  duration: 40,
  transfers: 0
})

const handleEvents = async (route: Route, state: AppApiState, key: string, uuid: string) => {
  const request = route.request()
  if (key === 'GET /api/events') {
    if (state.failNextEventsList) {
      state.failNextEventsList = false
      return replyError(route, 500, 'Internal Server Error')
    }
    return reply(route, EventSchema.array(), state.events)
  }
  const event = state.events.find((item) => item.uuid === uuid)
  if (!event) return replyError(route, 404, 'Not Found')
  if (key === 'GET /api/events/:id') {
    return reply(route, EventDetailSchema, {
      ...event,
      referenceUrls: [{ uuid, type: 'announce', url: 'https://x.com/bic_sapporo/status/1' }],
      comments: commentsOf(state, uuid)
    })
  }
  if (key === 'GET /api/events/:id/comments') return reply(route, ListCommentsResponseSchema, commentsOf(state, uuid))
  if (key === 'POST /api/events/:id/comments') {
    if (state.failNextCommentPost) {
      state.failNextCommentPost = false
      return replyError(route, 500, 'Internal Server Error')
    }
    const body = readBody(request, CreateCommentRequestSchema)
    const comment = { ...body, id: randomUUID(), createdAt: FIXED_NOW, verified: false }
    // 本番と同じく新しい投稿を先頭に返す。
    state.comments.set(uuid, [comment, ...commentsOf(state, uuid)])
    return reply(route, CommentResponseSchema, comment, 201)
  }
  return handleUnknown(route, state)
}

const handleVotes = async (route: Route, state: AppApiState, key: string, characterId: string) => {
  if (key === 'GET /api/votes') {
    return reply(
      route,
      VoteCountListSchema,
      [...state.votes].map(([id, count]) => ({ key: id, count }))
    )
  }
  if (key === 'POST /api/votes/bulk') {
    const { characterIds } = readBody(route.request(), BulkVoteRequestSchema)
    const results = characterIds.map((id) => ({ characterId: id, status: castVote(state, id) }))
    const votedCount = results.filter((item) => item.status === 'voted').length
    return reply(route, BulkVoteResponseSchema, {
      success: true,
      results,
      votedCount,
      skippedCount: results.length - votedCount,
      nextVoteDate: NEXT_VOTE_DATE,
      newBadges: []
    })
  }
  if (key === 'POST /api/votes/:id') {
    if (castVote(state, characterId) === 'skipped') return replyError(route, 400, '本日の投票は完了しています。')
    return reply(route, VoteResponseSchema, {
      success: true,
      message: '投票ありがとうございます！',
      nextVoteDate: NEXT_VOTE_DATE,
      newBadges: []
    })
  }
  return handleUnknown(route, state)
}

const handleGroups = async (route: Route, state: AppApiState, key: string, id: string) => {
  const events = state.events.filter((event) => event.groupId === GROUP_ID)
  const group = { ...GROUP, eventCount: events.length }
  if (key === 'GET /api/event-groups') return reply(route, EventGroupSchema.array(), [group])
  if (key === 'GET /api/event-groups/:id') {
    return id === GROUP_ID
      ? reply(route, EventGroupDetailSchema, { ...group, events })
      : replyError(route, 404, 'Not Found')
  }
  return handleUnknown(route, state)
}

const handleStats = async (route: Route, state: AppApiState, key: string, path: string | null) => {
  if (key === 'GET /api/stats') {
    const count = path === null ? state.pageViews.length : state.pageViews.filter((item) => item === path).length
    return reply(route, PageViewStatsSchema, { total: 1000 + count, today: 10 + count })
  }
  if (key === 'POST /api/stats') {
    state.pageViews.push(readBody(route.request(), TrackPageViewSchema).path)
    return reply(route, TrackPageViewResponseSchema, { success: true })
  }
  return handleUnknown(route, state)
}

const handleUnknown = async (route: Route, state: AppApiState) => {
  const request = route.request()
  state.unhandled.push(`${request.method()} ${new URL(request.url()).pathname}`)
  await replyError(route, 501, 'Not stubbed')
}

const handleApi = async (route: Route, state: AppApiState) => {
  if (state.offline) return route.abort('internetdisconnected')
  const request = route.request()
  const url = new URL(request.url())
  const [, , resource, id = '', child] = url.pathname.split('/')
  const path = [resource, ...(id ? [id === 'bulk' ? id : ':id'] : []), ...(child ? [child] : [])].join('/')
  const key = `${request.method()} /api/${path}`
  if (resource === 'events') return handleEvents(route, state, key, id)
  if (resource === 'votes') return handleVotes(route, state, key, id)
  if (resource === 'event-groups') return handleGroups(route, state, key, id)
  if (resource === 'stats') return handleStats(route, state, key, url.searchParams.get('path'))
  if (key === 'POST /api/directions') {
    const [first, ...rest] = readBody(request, RouteRequestSchema).legs
    return reply(route, RouteResponseSchema, {
      status: 'estimated',
      legs: [buildLeg(first), ...rest.map(buildLeg)]
    })
  }
  return handleUnknown(route, state)
}

/** 本番ビルドの配信で不足する応答を補う。外部通信の遮断より後に呼ぶこと。 */
export const prepareProductionBuild = async (page: Page, preserveServiceWorker = false) => {
  if (!preserveServiceWorker) {
    await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'))
  }
  await page.route('**/cdn-cgi/access/get-identity', (route) => route.fulfill({ json: {} }))
  await page.route('**/images/characters/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    })
  )
}

/**
 * アプリの API をメモリ上の状態で置き換え、外部ホストへの通信を遮断する。
 * 状態はページではなくテスト側で保持するため、page.reload() 後も残る。
 */
export const installAppApiStub = async (page: Page, options: AppApiOptions = {}): Promise<AppApiState> => {
  const state: AppApiState = {
    events: seedEvents(),
    comments: new Map(),
    votes: new Map([
      ['sapporo', 42],
      ['akiba', 30],
      ['hiroshima', 20]
    ]),
    votedToday: new Set(),
    pageViews: [],
    unhandled: [],
    failNextCommentPost: false,
    failNextEventsList: false,
    offline: false,
    ...options
  }
  await page.clock.setFixedTime(FIXED_NOW)
  // 外部のフォント・解析・X・Firebase は空の応答で完結させ、オフラインでも同じ結果にする。
  await page.route(
    (url) => url.protocol.startsWith('http') && url.host !== '127.0.0.1:15320',
    (route) => route.fulfill({ status: 200, body: '' })
  )
  await prepareProductionBuild(page, options.preserveServiceWorker)
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => handleApi(route, state)
  )
  return state
}

/** 意図して起こす HTTP エラー。count 回（省略時は 1 回）ちょうど発生しなければ失敗にする。 */
export type ExpectedFault = { method: string; path: string | RegExp; status: number; count?: number }

export type PageErrorGuards = {
  expectFaults: (...faults: ExpectedFault[]) => void
  /** アプリ自身が出す console.error。指定したパターンは必ず 1 回以上発生しなければ失敗にする。 */
  expectConsoleErrors: (...patterns: RegExp[]) => void
  assertClean: () => void
}

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : url)

const isFault = (fault: ExpectedFault, path: string, status: number) =>
  fault.status === status && (typeof fault.path === 'string' ? fault.path === path : fault.path.test(path))

/**
 * 未捕捉例外・HTTP エラー応答・console.error を集め、宣言した失敗と過不足なく一致することを確かめる。
 * 未捕捉例外は許可する手段を用意しない。
 */
export const attachPageErrorGuards = (page: Page): PageErrorGuards => {
  const pageErrors: string[] = []
  const failures: { method: string; path: string; status: number }[] = []
  const consoleErrors: { text: string; path: string }[] = []
  const faults: ExpectedFault[] = []
  const patterns: RegExp[] = []
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() < 400) return
    failures.push({ method: response.request().method(), path: pathOf(response.url()), status: response.status() })
  })
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const path = pathOf(message.location().url)
    // page.clock はタイマー内の未捕捉例外を console.error に変えるため、未捕捉例外として扱う。
    if (path === '' && message.text().includes('at ClockController.'))
      return pageErrors.push(`pageerror: ${message.text()}`)
    consoleErrors.push({ text: `console.error: ${message.text()} (${path})`, path })
  })
  // ブラウザが HTTP エラーごとに出す定型文は、宣言済みの応答に対応するものだけを許可する。
  const isExpectedConsole = ({ text, path }: { text: string; path: string }) => {
    const status = /Failed to load resource: .* status of (\d+)/.exec(text)?.[1]
    if (status !== undefined) return faults.some((fault) => isFault(fault, path, Number(status)))
    return patterns.some((pattern) => pattern.test(text))
  }
  const matched = (fault: ExpectedFault) =>
    failures.filter((item) => item.method === fault.method && isFault(fault, item.path, item.status))
  return {
    expectFaults: (...items) => {
      faults.push(...items)
    },
    expectConsoleErrors: (...items) => {
      patterns.push(...items)
    },
    assertClean: () => {
      const declared = new Set(faults.flatMap(matched))
      const unexpected = failures.filter((item) => !declared.has(item))
      const unmet = faults
        .map((fault) => ({ count: 1, ...fault, actual: matched(fault).length }))
        .filter((fault) => fault.actual !== fault.count)
      const missing = patterns.filter((pattern) => !consoleErrors.some((error) => pattern.test(error.text)))
      expect([
        ...pageErrors,
        ...unexpected.map((item) => `unexpected response: ${item.method} ${item.path} ${item.status}`),
        ...consoleErrors.filter((error) => !isExpectedConsole(error)).map((error) => error.text),
        ...unmet.map((item) => `fault: ${item.method} ${item.path} ${item.status} ${item.actual}/${item.count} times`),
        ...missing.map((pattern) => `expected console.error missing: ${pattern}`)
      ]).toEqual([])
    }
  }
}
