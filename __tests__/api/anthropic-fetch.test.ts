import { expect, test } from 'bun:test'
import { anthropicMessagesUrl, fetchAnthropic, isAllowedAnthropicBaseUrl } from '@api/lib/anthropic-fetch'

// 実通信はしない。応答は本文の破棄を記録できる ReadableStream で作る。
const trackedResponse = (status: number) => {
  const cancelled: boolean[] = []
  const body = new ReadableStream({
    cancel: () => {
      cancelled.push(true)
    }
  })
  return { cancelled, response: new Response(body, { status, headers: { location: 'https://evil.example.test/' } }) }
}

const environments = [undefined, 'dev', 'prod']

test('公開ホストの https は local 以外でも通る', () => {
  const allowed = [
    'https://api.anthropic.com',
    'https://synthetic-model.example.test/gateway/',
    'https://benchmark.invalid',
    'https://172.15.0.1',
    'https://172.32.0.1',
    'https://fc.example.com',
    'https://10.example.com',
    'https://[2606:4700::1111]'
  ]
  for (const environment of environments)
    for (const url of allowed) expect(isAllowedAnthropicBaseUrl(url, environment), url).toBe(true)
})

test('local 以外は http・内部アドレス・不正な URL を拒否する', () => {
  const rejected = [
    'http://api.anthropic.com',
    'ftp://api.anthropic.com',
    'https://localhost',
    'https://LOCALHOST.:8787',
    'https://api.localhost',
    'https://127.0.0.1',
    'https://127.1',
    'https://2130706433',
    'https://0.0.0.0',
    'https://[::1]',
    'https://[::]',
    'https://[::ffff:127.0.0.1]',
    'https://169.254.169.254/latest/meta-data',
    'https://[fe80::1]',
    'https://10.0.0.1',
    'https://172.16.0.1',
    'https://172.31.255.255',
    'https://192.168.1.1',
    'https://[fc00::1]',
    'https://[fd12:3456::1]',
    'https://printer.local',
    'https://metadata.google.internal',
    'api.anthropic.com',
    'not a url',
    ''
  ]
  for (const environment of environments)
    for (const url of rejected) expect(isAllowedAnthropicBaseUrl(url, environment), url).toBe(false)
})

test('local は http のループバックを通し、http / https 以外は拒否する', () => {
  for (const url of ['http://127.0.0.1:8787', 'http://localhost:8787', 'https://api.anthropic.com'])
    expect(isAllowedAnthropicBaseUrl(url, 'local'), url).toBe(true)
  for (const url of ['file:///etc/hosts', 'ftp://127.0.0.1', 'not a url'])
    expect(isAllowedAnthropicBaseUrl(url, 'local'), url).toBe(false)
})

test('末尾のスラッシュを除いて /v1/messages を付ける', () => {
  expect(anthropicMessagesUrl('https://model.example.test/gateway///')).toBe(
    'https://model.example.test/gateway/v1/messages'
  )
})

test('呼び出し側の指定にかかわらず redirect は manual で送り、ほかの指定は保つ', async () => {
  const signal = AbortSignal.timeout(1000)
  const inits: RequestInit[] = []
  await fetchAnthropic(
    async (_url, init) => {
      inits.push(init)
      return new Response('{}')
    },
    'https://model.example.test/v1/messages',
    { method: 'POST', redirect: 'follow', signal }
  )
  expect(inits).toEqual([{ method: 'POST', redirect: 'manual', signal }])
})

test('3xx とエラー応答は本文を破棄し、成功応答の本文は読める', async () => {
  for (const status of [301, 302, 307, 308, 400, 401, 429, 500, 529]) {
    const tracked = trackedResponse(status)
    const response = await fetchAnthropic(async () => tracked.response, 'https://model.example.test', {})
    expect(response.status).toBe(status)
    expect(tracked.cancelled, String(status)).toEqual([true])
  }
  const response = await fetchAnthropic(async () => Response.json({ ok: 1 }), 'https://model.example.test', {})
  expect(await response.json()).toEqual({ ok: 1 })
})

test('本文の無いエラー応答と、破棄に失敗する本文でも応答を返す', async () => {
  const empty = await fetchAnthropic(async () => new Response(null, { status: 503 }), 'https://model.example.test', {})
  expect(empty.status).toBe(503)
  const body = new ReadableStream({ cancel: () => Promise.reject(new Error('synthetic cancel failure')) })
  const failing = await fetchAnthropic(
    async () => new Response(body, { status: 500 }),
    'https://model.example.test',
    {}
  )
  expect(failing.status).toBe(500)
})
