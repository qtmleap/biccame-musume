import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { rewriteIndexHtml } from '@api/middleware/og-rewrite'
import * as eventQueries from '@api/services/event-service-queries'
import type { Bindings, Variables } from '@api/types/bindings'
import type { EventDetail } from '@biccame/shared/schemas/event.dto'
import dayjs from 'dayjs'
import { Hono } from 'hono'

const EVENT_ID = '550e8400-e29b-41d4-a716-446655440000'
const TAIL = '<div id="tail-marker">tail</div>'
const INDEX_HTML = `<!doctype html><html><head><title>default</title>
<meta name="description" content="default" />
<meta property="og:type" content="website" />
<meta property="og:url" content="https://example.com/" />
<meta property="og:title" content="default" />
<meta property="og:description" content="default" />
<meta property="og:image" content="https://example.com/a.webp" />
<meta name="twitter:url" content="https://example.com/" />
<meta name="twitter:title" content="default" />
<meta name="twitter:description" content="default" />
<meta name="twitter:image" content="https://example.com/a.webp" />
<link rel="canonical" href="https://example.com/" />
</head><body>${TAIL}</body></html>`

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>()
app.get('*', (c) => rewriteIndexHtml(c, new Response(INDEX_HTML)))

const render = async (path: string): Promise<string> => (await app.request(path, {}, {})).text()

const count = (html: string, needle: string): number => html.split(needle).length - 1

const eventWithTitle = (title: string): EventDetail => ({
  uuid: EVENT_ID,
  category: 'limited_card',
  title,
  stores: ['akiba'],
  startDate: dayjs('2026-01-01T00:00:00Z').toDate(),
  conditions: [],
  isVerified: true,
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

afterEach(() => mock.restore())

// [入力, エスケープ後に文字どおり現れるべき文字列]
const patterns = [
  ["$'", '$&#39;'],
  ['$&', '$&amp;'],
  ['$$', '$$'],
  ["it's", 'it&#39;s']
] as const

for (const [raw, escaped] of patterns) {
  test(`URL パスの ${raw} は展開されず文字どおり埋め込まれる`, async () => {
    const html = await render(`/x${raw}y`)
    const url = `https://biccame-musume.com/x${escaped}y`
    expect(html).toContain(`<link rel="canonical" href="${url}" />`)
    expect(html).toContain(`<meta property="og:url" content="${url}" />`)
    expect(html).toContain(`<meta name="twitter:url" content="${url}" />`)
    expect(count(html, TAIL)).toBe(1)
    expect(count(html, '<!doctype html>')).toBe(1)
  })
}

test('URL パスの $` は % エンコードされ、前方の HTML を複製しない', async () => {
  const html = await render('/x$`y')
  expect(html).toContain('<link rel="canonical" href="https://biccame-musume.com/x$%60y" />')
  expect(count(html, '<!doctype html>')).toBe(1)
})

for (const [raw, escaped] of [...patterns, ['$`', '$`'] as const]) {
  test(`イベント名の ${raw} は展開されず文字どおり埋め込まれる`, async () => {
    spyOn(eventQueries, 'getEvent').mockResolvedValue(eventWithTitle(`A${raw}B`))
    const html = await render(`/events/${EVENT_ID}`)
    const title = `A${escaped}B | ビッカメ娘イベント`
    expect(html).toContain(`<title>${title}</title>`)
    expect(html).toContain(`<meta property="og:title" content="${title}" />`)
    expect(html).toContain(`<meta name="twitter:title" content="${title}" />`)
    expect(html).toContain(`<meta name="description" content="A${escaped}B 2026/01/01 〜" />`)
    expect(count(html, TAIL)).toBe(1)
    expect(count(html, '<!doctype html>')).toBe(1)
  })
}

test("$' を繰り返した URL でも出力サイズは入力に比例する範囲に収まる", async () => {
  const repeat = 500
  const html = await render(`/${"$'".repeat(repeat)}`)
  // URL を埋め込むのは og:url / twitter:url / canonical の 3 箇所。$' は 6 文字の $&#39; になる。
  const embedded = 3 * ("$'".length + '&#39;'.length) * repeat
  expect(html.length).toBeLessThan(INDEX_HTML.length + embedded + 2_000)
  expect(count(html, TAIL)).toBe(1)
})

test('イベント名の引用符とタグは属性や要素を抜け出せない', async () => {
  spyOn(eventQueries, 'getEvent').mockResolvedValue(eventWithTitle(`"><script>alert('x')</script>`))
  const html = await render(`/events/${EVENT_ID}`)
  expect(html).not.toContain('<script>')
  expect(html).toContain('&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;')
})
