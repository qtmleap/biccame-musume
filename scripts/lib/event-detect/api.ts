import type { ChartsResponse } from '@biccame/shared/event-detect/charts'
import { type Analysis, analyze, eventSummaries, type PostRow, relatedPosts } from './analysis'
import {
  buildEmulatedCache,
  buildEmulatedDetail,
  buildGapsResponse,
  type EmulatedCache,
  listEmulatedEvents
} from './api-emulated'
import {
  type ApiContext,
  buildAccounts,
  buildEventView,
  buildKeywords,
  buildPostView,
  buildSummary,
  listFilteredPosts
} from './api-views'
import { chartStats } from './charts'
import { parseStatusUrl } from './gold'
import {
  EmulatedIdSchema,
  EmulatedQuerySchema,
  KeywordsRequestSchema,
  LabelRequestSchema,
  type Labels,
  type PostQuery,
  PostQuerySchema,
  type PostView
} from './schema'

// ローカルビューワの API。配信側（scripts/lib/event-detect/serve.ts）から切り離してテストできるよう、
// Request → Response の関数として組み立てる。パスは VIEWER_BASE を除いた /api/... で受ける。
// 応答の組み立ては api-views.ts と api-emulated.ts にあり、ここは状態と経路の振り分けだけを持つ。

export type { ApiContext } from './api-views'

export const createApi = (context: ApiContext) => {
  const state: {
    analysis: Analysis
    labels: Labels
    /** チャートの集計。どの analysis から作ったかを持ち、analysis が作り直されたら使わない */
    charts?: { analysis: Analysis; result: ChartsResponse }
    /** LLM イベントの行。言及は analysis の投稿に結びつけるので、analysis が作り直されたら作り直す */
    emulated?: EmulatedCache
  } = {
    analysis: analyze({
      posts: context.posts,
      events: context.events,
      accounts: context.accounts,
      characterNames: context.characterNames
    }),
    labels: context.labels
  }

  const source = () => ({ analysis: state.analysis, labels: state.labels, judgements: context.judgements })

  const view = (row: PostRow): PostView => buildPostView(row, source())

  /** チャートの集計。全行の走査になるので、分析が変わる（キーワードの無効化）までは同じ結果を返す */
  const charts = (): ChartsResponse => {
    const cached = state.charts
    if (cached && cached.analysis === state.analysis) return cached.result
    const result = chartStats(state.analysis, context.judgements, context.emulated ? context.emulated.events : [])
    state.charts = { analysis: state.analysis, result }
    return result
  }

  /** LLM イベントの行。分析が変わる（キーワードの無効化）までは同じものを返す */
  const emulatedCache = (): EmulatedCache => {
    const cached = state.emulated
    if (cached && cached.analysis === state.analysis) return cached
    const built = buildEmulatedCache(context.emulated, state.analysis)
    state.emulated = built
    return built
  }

  const listPosts = (query: PostQuery) => {
    const rows = listFilteredPosts(query, source())
    return { total: rows.length, posts: rows.slice(query.offset, query.offset + query.limit).map(view) }
  }

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const path = url.pathname
    if (request.method === 'GET' && path === '/api/summary')
      return Response.json(buildSummary(context, state.analysis, state.labels))
    if (request.method === 'GET' && path === '/api/accounts')
      return Response.json({ accounts: buildAccounts(state.analysis) })
    if (request.method === 'GET' && path === '/api/charts') return Response.json(charts())
    if (request.method === 'GET' && path === '/api/keywords') return Response.json(buildKeywords(state.analysis))
    if (request.method === 'POST' && path === '/api/keywords') {
      const body = KeywordsRequestSchema.safeParse(await readJson(request))
      if (!body.success) return badRequest(body.error.message)
      state.analysis = analyze({
        posts: context.posts,
        events: context.events,
        accounts: context.accounts,
        characterNames: context.characterNames,
        disabled: body.data.disabled,
        disabledExcludes: body.data.disabledExcludes
      })
      return Response.json(buildKeywords(state.analysis))
    }
    if (request.method === 'GET' && path === '/api/posts') {
      const query = PostQuerySchema.safeParse(Object.fromEntries(url.searchParams))
      if (!query.success) return badRequest(query.error.message)
      return Response.json(listPosts(query.data))
    }
    if (request.method === 'GET' && path === '/api/events')
      return Response.json({ events: eventSummaries(state.analysis).map(buildEventView) })
    if (request.method === 'GET' && path === '/api/gaps')
      return Response.json(buildGapsResponse(await context.readGapEvents(), state.analysis, view))
    if (request.method === 'GET' && path === '/api/emulated') {
      const query = EmulatedQuerySchema.safeParse(Object.fromEntries(url.searchParams))
      if (!query.success) return badRequest(query.error.message)
      return Response.json(
        listEmulatedEvents(query.data, emulatedCache().items, context.emulated ? context.emulated.emulatedAt : null)
      )
    }
    const emulatedMatch = /^\/api\/emulated\/([^/]+)$/.exec(path)
    if (request.method === 'GET' && emulatedMatch) {
      const id = EmulatedIdSchema.safeParse(emulatedMatch[1])
      const item = id.success ? emulatedCache().byId.get(id.data) : undefined
      return item ? Response.json(buildEmulatedDetail(item, view)) : notFound()
    }
    const eventMatch = /^\/api\/events\/([0-9a-f-]{36})$/.exec(path)
    if (request.method === 'GET' && eventMatch) {
      const summary = eventSummaries(state.analysis).find((entry) => entry.event.uuid === eventMatch[1])
      if (!summary) return notFound()
      return Response.json({
        event: {
          ...buildEventView(summary),
          referenceUrls: summary.event.referenceUrls.map((reference) => {
            const status = parseStatusUrl(reference.url)
            return { ...reference, archived: status ? state.analysis.rowById.has(status.id) : false }
          })
        },
        posts: relatedPosts(state.analysis, summary.event.uuid).map(view)
      })
    }
    const labelMatch = /^\/api\/labels\/(\d+)$/.exec(path)
    if (labelMatch && (request.method === 'PUT' || request.method === 'DELETE')) {
      if (!state.analysis.rowById.has(labelMatch[1])) return notFound()
      const next = { ...state.labels }
      if (request.method === 'DELETE') delete next[labelMatch[1]]
      else {
        const body = LabelRequestSchema.safeParse(await readJson(request))
        if (!body.success) return badRequest(body.error.message)
        next[labelMatch[1]] = { ...body.data, updatedAt: context.now() }
      }
      await context.saveLabels(next)
      state.labels = next
      return Response.json({ label: next[labelMatch[1]] === undefined ? null : next[labelMatch[1]] })
    }
    return notFound()
  }

  return { handle, analysis: (): Analysis => state.analysis }
}

const readJson = async (request: Request): Promise<unknown> => {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

const badRequest = (message: string) => Response.json({ error: message }, { status: 400 })

const notFound = () => Response.json({ error: 'not found' }, { status: 404 })
