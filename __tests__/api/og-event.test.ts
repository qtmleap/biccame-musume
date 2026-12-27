import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import * as ogImage from '@api/lib/og-event-image'
import { resolveOgMeta } from '@api/lib/og-meta'
import og from '@api/routes/og'
import * as eventQueries from '@api/services/event-service-queries'
import type { Bindings } from '@api/types/bindings'
import type { EventDetail } from '@biccame/shared/schemas/event.dto'
import dayjs from 'dayjs'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'

const EVENT_ID = '550e8400-e29b-41d4-a716-446655440000'
const PNG = new Uint8Array([137, 80, 78, 71])
const DRAFT_TITLE = '未公開の下書きイベント'

const event = (isVerified: boolean): EventDetail => ({
  uuid: EVENT_ID,
  category: 'limited_card',
  title: isVerified ? '公開イベント' : DRAFT_TITLE,
  stores: ['akiba'],
  startDate: dayjs('2026-01-01T00:00:00Z').toDate(),
  endDate: dayjs('2026-01-31T00:00:00Z').toDate(),
  conditions: [],
  isVerified,
  isPreliminary: false,
  characterIds: [],
  status: 'ended',
  daysUntil: 0,
  interestedCount: 0,
  completedCount: 0,
  createdAt: dayjs('2026-01-01T00:00:00Z').toDate(),
  updatedAt: dayjs('2026-01-01T00:00:00Z').toDate(),
  referenceUrls: [],
  comments: []
})

const app = new Hono<{ Bindings: Bindings }>()
app.onError((error, c) => c.json({ message: error.message }, error instanceof HTTPException ? error.status : 500))
app.route('/og', og)
app.get('/events/:id', async (c) => c.json(await resolveOgMeta(c.env, c.req.url)))

const setup = () => {
  const kv = {
    getWithMetadata: mock(async () => ({ value: null, metadata: null })),
    put: mock(async () => {})
  }
  const render = spyOn(ogImage, 'renderEventOgImage').mockResolvedValue(PNG)
  const request = (path: string) => app.request(path, {}, { BICCAME_MUSUME_EVENTS: kv })
  return { kv, render, request }
}

afterEach(() => mock.restore())

for (const path of [`/og/events/${EVENT_ID}`, `/og/events/${EVENT_ID}.png`]) {
  test(`未確認イベントの ${path} は 404 で、描画もキャッシュもしない`, async () => {
    spyOn(eventQueries, 'getEvent').mockResolvedValue(event(false))
    const { kv, render, request } = setup()
    const response = await request(path)
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain(DRAFT_TITLE)
    expect(render).not.toHaveBeenCalled()
    expect(kv.getWithMetadata).not.toHaveBeenCalled()
    expect(kv.put).not.toHaveBeenCalled()
  })
}

test('確認済みイベントは画像を返し、キャッシュへ保存する', async () => {
  spyOn(eventQueries, 'getEvent').mockResolvedValue(event(true))
  const { kv, render, request } = setup()
  const response = await request(`/og/events/${EVENT_ID}.png`)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG)
  expect(render).toHaveBeenCalledTimes(1)
  expect(kv.put).toHaveBeenCalledTimes(1)
})

test('存在しないイベントの画像は 404', async () => {
  spyOn(eventQueries, 'getEvent').mockRejectedValue(new HTTPException(404, { message: 'Not Found' }))
  const { render, request } = setup()
  expect((await request(`/og/events/${EVENT_ID}.png`)).status).toBe(404)
  expect(render).not.toHaveBeenCalled()
})

test('未確認イベントのページは既定の OG メタデータになる', async () => {
  spyOn(eventQueries, 'getEvent').mockResolvedValue(event(false))
  const body = await (await setup().request(`/events/${EVENT_ID}`)).json()
  expect(body).toMatchObject({
    title: 'ビッカメ娘 -ビッカメ娘推し活応援プロジェクト-',
    image: 'https://biccame-musume.com/og_image.webp',
    type: 'website'
  })
  expect(JSON.stringify(body)).not.toContain(DRAFT_TITLE)
})

test('確認済みイベントのページはイベント固有の OG メタデータになる', async () => {
  spyOn(eventQueries, 'getEvent').mockResolvedValue(event(true))
  const body = await (await setup().request(`/events/${EVENT_ID}`)).json()
  expect(body).toMatchObject({
    title: '公開イベント | ビッカメ娘イベント',
    image: `https://biccame-musume.com/og/events/${EVENT_ID}.png`,
    type: 'article'
  })
})
