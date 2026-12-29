import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import { resolveAnthropicCredentials, resolveSecretValue } from '@api/lib/anthropic-fetch'
import { createExtractEvaluateRoutes } from '@api/routes/admin-event-detect-extract'
import { extractWebhookEvents } from '@api/services/webhook-extraction'
import { listGatewayExtractionModels } from '@api/services/webhook-models'
import { generateEventTitle } from '@api/services/webhook-title'
import type { Bindings, SecretStoreBinding, SecretValue } from '@api/types/bindings'
import { extractionSystem, extractionTool } from '@biccame/shared/event-detect/extraction'
import type { DetectPost } from '@biccame/shared/event-detect/post'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

// 接続先とトークンを Secrets Store のバインディングと文字列の secret のどちらからでも読めることを確かめる。
// 実通信はしない: 通信はモック、D1 は Miniflare のローカル。

const HOST = 'gateway.example.test'
const BASE_URL = `https://${HOST}/llm/`
const TOKEN = 'synthetic-private-token'

/** Secrets Store のバインディングの代わり。読み取り回数も数える */
const store = (value: string) => {
  const reads: string[] = []
  const binding: SecretStoreBinding = {
    get: async () => {
      reads.push('get')
      return value
    }
  }
  return { binding, reads }
}
/** 秘密値を含む例外で失敗するバインディング */
const rejecting: SecretStoreBinding = {
  get: () => Promise.reject(new Error(`failed to read ${TOKEN} for ${BASE_URL}`))
}
const throwing: SecretStoreBinding = {
  get: () => {
    throw new Error(`failed to read ${TOKEN} for ${BASE_URL}`)
  }
}

type Credentials = { ANTHROPIC_BASE_URL?: SecretValue; ANTHROPIC_AUTH_TOKEN?: SecretValue }

/** 成功する組み合わせ。文字列と Secrets Store の混在は移行の途中で起こる */
const readable: [string, Credentials][] = [
  [
    '両方とも Secrets Store',
    { ANTHROPIC_BASE_URL: store(BASE_URL).binding, ANTHROPIC_AUTH_TOKEN: store(TOKEN).binding }
  ],
  ['両方とも文字列', { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_AUTH_TOKEN: TOKEN }],
  ['接続先だけ Secrets Store', { ANTHROPIC_BASE_URL: store(BASE_URL).binding, ANTHROPIC_AUTH_TOKEN: TOKEN }],
  ['トークンだけ Secrets Store', { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_AUTH_TOKEN: store(TOKEN).binding }]
]
/** 未設定として扱う組み合わせ */
const unreadable: [string, Credentials][] = [
  ['どちらも無い', {}],
  ['接続先の取得に失敗', { ANTHROPIC_BASE_URL: rejecting, ANTHROPIC_AUTH_TOKEN: store(TOKEN).binding }],
  ['トークンの取得に失敗', { ANTHROPIC_BASE_URL: store(BASE_URL).binding, ANTHROPIC_AUTH_TOKEN: rejecting }],
  ['両方の取得に失敗', { ANTHROPIC_BASE_URL: rejecting, ANTHROPIC_AUTH_TOKEN: rejecting }],
  ['同期的な例外', { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_AUTH_TOKEN: throwing }],
  ['Secrets Store の空の値', { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_AUTH_TOKEN: store('').binding }],
  ['文字列の空白', { ANTHROPIC_BASE_URL: ' \n', ANTHROPIC_AUTH_TOKEN: TOKEN }]
]

const spies: Mock<typeof console.warn>[] = []
beforeEach(() => {
  spies.push(
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(console, level).mockImplementation(() => {})
    )
  )
})
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})
const logged = () => spies.flatMap((spy) => spy.mock.calls)
/** Error は JSON にすると中身が消えるので、文字列にして調べる */
const expectNoLeak = () => {
  const lines = logged()
    .flat()
    .map((entry) => (entry instanceof Error ? `${entry.message}\n${entry.stack}` : Bun.inspect(entry)))
    .join('\n')
  for (const secret of [TOKEN, HOST, 'failed to read']) expect(lines).not.toContain(secret)
}

type Call = { url: string; init: RequestInit }
const recorder = (respond: () => Response) => {
  const calls: Call[] = []
  const fetcher = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return respond()
  }
  return { calls, fetcher }
}
const expectAuthorized = (call: Call | undefined, path: string) => {
  expect(call?.url).toBe(`https://${HOST}/llm${path}`)
  const headers = new Headers(call?.init.headers)
  expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
  expect(headers.get('x-api-key')).toBe(TOKEN)
}

test('resolveSecretValue: 文字列とバインディングの値をそのまま返し、空・空白は未設定にする', async () => {
  expect(await resolveSecretValue(undefined)).toBeUndefined()
  expect(await resolveSecretValue(TOKEN)).toBe(TOKEN)
  expect(await resolveSecretValue(store(TOKEN).binding)).toBe(TOKEN)
  for (const blank of ['', ' ', '\t\n']) {
    expect(await resolveSecretValue(blank)).toBeUndefined()
    expect(await resolveSecretValue(store(blank).binding)).toBeUndefined()
  }
  expect(logged()).toEqual([])
})

test('resolveSecretValue: 取得の失敗は例外にせず、秘密値も例外も一切ログに出さない', async () => {
  expect(await resolveSecretValue(rejecting)).toBeUndefined()
  expect(await resolveSecretValue(throwing)).toBeUndefined()
  expect(logged()).toEqual([])
})

test('resolveAnthropicCredentials: 文字列・Secrets Store・混在のどれでも読め、片方でも欠ければ undefined', async () => {
  for (const [name, env] of readable)
    expect(await resolveAnthropicCredentials(env), name).toEqual({ baseUrl: BASE_URL, token: TOKEN })
  for (const [name, env] of unreadable) expect(await resolveAnthropicCredentials(env), name).toBeUndefined()
  expect(logged()).toEqual([])
})

test('resolveAnthropicCredentials: 1 回の解決でそれぞれのバインディングを 1 回だけ読む', async () => {
  const baseUrl = store(BASE_URL)
  const token = store(TOKEN)
  await resolveAnthropicCredentials({ ANTHROPIC_BASE_URL: baseUrl.binding, ANTHROPIC_AUTH_TOKEN: token.binding })
  expect(baseUrl.reads).toHaveLength(1)
  expect(token.reads).toHaveLength(1)
})

const post: DetectPost = {
  id: '2109221721773576490',
  text: '本日から限定名刺をどなたでも配布します。',
  screenName: 'bic_akiba',
  kind: 'original',
  createdAt: '2026-10-11T00:00:00Z',
  url: 'https://x.com/bic_akiba/status/2109221721773576490',
  media: []
}
const extracted = { events: [{ item: '限定名刺', stores: ['akiba'], characterIds: [], evidence: [post.text] }] }
const answer = (input: unknown) => Response.json({ content: [{ type: 'tool_use', name: 'answer', input }] })
const internalUrl = { ANTHROPIC_BASE_URL: store('https://169.254.169.254').binding, ANTHROPIC_AUTH_TOKEN: TOKEN }

test('extractWebhookEvents: 読めれば抽出し、読めない・許可しない接続先なら送らずに extraction_not_configured', async () => {
  for (const [name, env] of readable) {
    const { calls, fetcher } = recorder(() => answer(extracted))
    const result = await extractWebhookEvents({ ENVIRONMENT: 'dev', ...env }, post, fetcher)
    expect(result.events, name).toHaveLength(1)
    expect(calls, name).toHaveLength(1)
    expectAuthorized(calls[0], '/v1/messages')
  }
  const { calls, fetcher } = recorder(() => answer(extracted))
  for (const [name, env] of [...unreadable, ['内部アドレス', internalUrl] as const])
    await expect(extractWebhookEvents({ ENVIRONMENT: 'dev', ...env }, post, fetcher), name).rejects.toMatchObject({
      code: 'extraction_not_configured'
    })
  expect(calls).toHaveLength(0)
  expectNoLeak()
})

test('listGatewayExtractionModels: 読めれば一覧を返し、読めない・許可しない接続先なら送らずに models_not_configured', async () => {
  for (const [name, env] of readable) {
    const { calls, fetcher } = recorder(() => Response.json({ data: [{ id: 'claude-haiku-5-5' }] }))
    expect(await listGatewayExtractionModels({ ENVIRONMENT: 'dev', ...env }, fetcher), name).toEqual({
      ok: true,
      models: [{ id: 'claude-haiku-5-5' }]
    })
    expectAuthorized(calls[0], '/v1/models')
  }
  const { calls, fetcher } = recorder(() => Response.json({ data: [] }))
  for (const [name, env] of [...unreadable, ['内部アドレス', internalUrl] as const])
    expect(await listGatewayExtractionModels({ ENVIRONMENT: 'dev', ...env }, fetcher), name).toEqual({
      ok: false,
      error: 'models_not_configured'
    })
  expect(calls).toHaveLength(0)
  expectNoLeak()
})

test('generateEventTitle: 読めれば題を返し、読めない・許可しない接続先なら送らずに not_configured', async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: 'anthropic-secrets-store-test',
      modules: true,
      script: 'export default {fetch(){return new Response("test")}}',
      compatibilityDate: '2026-05-11',
      d1Databases: ['DB']
    })
  )
  const input = {
    category: 'limited_card' as const,
    startDay: '2026-10-19',
    stores: ['akiba' as const],
    body: '10月19日より限定名刺を配布します'
  }
  try {
    const bindings = await mf.getBindings<Bindings>()
    // 手本の取得に使う列だけの表で足りる
    await bindings.DB.exec('CREATE TABLE events (title TEXT NOT NULL, category TEXT NOT NULL)')
    for (const [name, env] of readable) {
      const { calls, fetcher } = recorder(() => answer({ title: 'ハロウィン名刺' }))
      const result = await generateEventTitle({ ...bindings, ENVIRONMENT: 'dev', ...env }, input, { fetcher })
      expect(result, name).toEqual({ ok: true, title: 'ハロウィン名刺' })
      expectAuthorized(calls[0], '/v1/messages')
    }
    const { calls, fetcher } = recorder(() => answer({ title: 'ハロウィン名刺' }))
    const title = (env: Credentials) =>
      generateEventTitle({ ...bindings, ENVIRONMENT: 'dev', ...env }, input, { fetcher })
    for (const [name, env] of unreadable)
      expect(await title(env), name).toEqual({ ok: false, reason: 'not_configured' })
    expect(logged()).toEqual(unreadable.map(() => ['Title generation is not configured']))
    expect(await title(internalUrl)).toEqual({ ok: false, reason: 'not_configured' })
    expect(calls).toHaveLength(0)
    expectNoLeak()
  } finally {
    await mf.dispose()
  }
})

test('extract-evaluate: 読めれば content を返し、読めなければ送らずに 502 extraction_not_configured', async () => {
  const content = [{ type: 'tool_use', name: 'answer', input: { events: [] } }]
  const { calls, fetcher } = recorder(() => Response.json({ content }))
  const routes = createExtractEvaluateRoutes(fetcher)
  const request = async (env: Credentials) => {
    const response = await routes.request(
      'http://localhost:15175/admin/event-detect/extract-evaluate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-haiku-5-5',
          max_tokens: 4096,
          system: extractionSystem,
          messages: [{ role: 'user', content: JSON.stringify({ text: post.text }) }],
          tools: [extractionTool],
          tool_choice: { type: 'auto' }
        })
      },
      { ENVIRONMENT: 'local', ...env }
    )
    const body: unknown = JSON.parse(await response.text())
    return { status: response.status, body }
  }
  for (const [name, env] of readable) expect(await request(env), name).toEqual({ status: 200, body: { content } })
  expect(calls).toHaveLength(readable.length)
  for (const call of calls) expectAuthorized(call, '/v1/messages')
  for (const [name, env] of unreadable)
    expect(await request(env), name).toEqual({ status: 502, body: { error: 'extraction_not_configured' } })
  expect(calls).toHaveLength(readable.length)
  expectNoLeak()
})
