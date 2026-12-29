import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import adminRoutes from '@api/routes/admin/index'
import botRoutes from '@api/routes/admin-bot'
import { listGatewayExtractionModels } from '@api/services/webhook-models'
import { AdminBotModelsErrorSchema, AdminBotModelsResponseSchema } from '@biccame/shared/schemas/admin-bot.dto'

const HOST = 'gateway.example.test'
const TOKEN = 'synthetic-secret-token'
const env = { ENVIRONMENT: 'prod', ANTHROPIC_BASE_URL: `https://${HOST}/llm//`, ANTHROPIC_AUTH_TOKEN: TOKEN }
const unavailable = { ok: false, error: 'models_unavailable' } as const
const notConfigured = { ok: false, error: 'models_not_configured' } as const

const listFrom = (body: unknown) => listGatewayExtractionModels(env, async () => Response.json(body))

const spies: Mock<typeof console.warn>[] = []
beforeEach(() => {
  spies.push(
    ...(['log', 'info', 'warn', 'error'] as const).map((level) => spyOn(console, level).mockImplementation(() => {}))
  )
})
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})
const logged = () => spies.flatMap((spy) => spy.mock.calls)

test('Anthropic の一覧を接続先の順で返し、認証ヘッダーと期限を付けて GET する', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const result = await listGatewayExtractionModels(env, async (url, init) => {
    calls.push({ url, init })
    return Response.json({
      data: [
        { type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', created_at: '2026-01-01T00:00:00Z' },
        { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }
      ],
      has_more: false
    })
  })
  expect(result).toEqual({
    ok: true,
    models: [
      { id: 'claude-opus-5-6', displayName: 'Claude Opus 5.6' },
      { id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5' }
    ]
  })
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe(`https://${HOST}/llm/v1/models`)
  expect(calls[0].init.method).toBe('GET')
  expect(calls[0].init.redirect).toBe('manual')
  expect(calls[0].init.signal).toBeInstanceOf(AbortSignal)
  expect(calls[0].init.headers).toEqual({
    'anthropic-version': '2023-06-01',
    Authorization: `Bearer ${TOKEN}`,
    'x-api-key': TOKEN
  })
})

test('OpenAI 互換の data（name）と models（display_name）の形も読む', async () => {
  expect(
    await listFrom({
      object: 'list',
      data: [
        { id: 'openai/gpt-x', object: 'model', name: 'GPT X' },
        { id: 'local:model', object: 'model' }
      ]
    })
  ).toEqual({ ok: true, models: [{ id: 'openai/gpt-x', displayName: 'GPT X' }, { id: 'local:model' }] })
  expect(await listFrom({ models: [{ id: 'gemini-x', display_name: 'Gemini X' }] })).toEqual({
    ok: true,
    models: [{ id: 'gemini-x', displayName: 'Gemini X' }]
  })
  expect(await listFrom({ data: null, models: [{ id: 'gemini-x' }] })).toEqual({
    ok: true,
    models: [{ id: 'gemini-x' }]
  })
})

test('表示名は前後の空白を除き、空・ID と同じ・文字列以外なら付けない', async () => {
  expect(
    await listFrom({
      data: [
        { id: 'trimmed', display_name: '  Trimmed  ' },
        { id: 'blank', display_name: '   ' },
        { id: 'same', display_name: ' same ' },
        { id: 'null-name', display_name: null, name: 1 },
        { id: 'fallback', display_name: '', name: 'Fallback' },
        { id: 'both', display_name: 'Display', name: 'Name' }
      ]
    })
  ).toEqual({
    ok: true,
    models: [
      { id: 'trimmed', displayName: 'Trimmed' },
      { id: 'blank' },
      { id: 'same' },
      { id: 'null-name' },
      { id: 'fallback', displayName: 'Fallback' },
      { id: 'both', displayName: 'Display' }
    ]
  })
})

test('不正な ID を除き、重複は先に出たものだけを順序を保って残す', async () => {
  expect(
    await listFrom({
      data: [
        { id: 'model-b', display_name: 'First' },
        { id: '' },
        { id: '-leading-hyphen' },
        { id: 'has space' },
        { id: '<script>' },
        { id: 'a'.repeat(101) },
        { id: 1 },
        { display_name: 'No ID' },
        null,
        'model-string',
        { id: 'model-a' },
        { id: ' model-b ', display_name: 'Second' }
      ]
    })
  ).toEqual({ ok: true, models: [{ id: 'model-b', displayName: 'First' }, { id: 'model-a' }] })
  expect(await listFrom({ data: [] })).toEqual({ ok: true, models: [] })
})

test('除外と重複の除去をした後の 200 件までを返す', async () => {
  const entries = Array.from({ length: 250 }, (_, index) => ({ id: `model-${index}` }))
  const result = await listFrom({ data: [{ id: 'bad id' }, entries[0], ...entries] })
  expect(result).toEqual({ ok: true, models: entries.slice(0, 200) })
})

test('未設定・許可しない接続先では通信しない', async () => {
  const calls: string[] = []
  const rejected = [
    { ENVIRONMENT: 'prod' },
    { ...env, ANTHROPIC_BASE_URL: undefined },
    { ...env, ANTHROPIC_BASE_URL: '' },
    { ...env, ANTHROPIC_AUTH_TOKEN: undefined },
    { ...env, ANTHROPIC_AUTH_TOKEN: '' },
    ...[
      'not a url',
      `http://${HOST}`,
      'https://localhost',
      'https://127.0.0.1',
      'https://10.0.0.1',
      'https://169.254.169.254',
      'https://[::1]',
      'https://metadata.google.internal'
    ].map((url) => ({ ...env, ANTHROPIC_BASE_URL: url })),
    { ...env, ENVIRONMENT: undefined, ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080' }
  ]
  for (const candidate of rejected) {
    const result = await listGatewayExtractionModels(candidate, async (url) => {
      calls.push(url)
      return Response.json({ data: [] })
    })
    expect(result, JSON.stringify(candidate)).toEqual(notConfigured)
  }
  expect(calls).toEqual([])
})

test('local では手元のプロキシへ接続できる', async () => {
  const local = { ...env, ENVIRONMENT: 'local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080' }
  const result = await listGatewayExtractionModels(local, async () => Response.json({ data: [{ id: 'local-model' }] }))
  expect(result).toEqual({ ok: true, models: [{ id: 'local-model' }] })
})

test('失敗はすべて models_unavailable にし、URL・トークン・本文を記録しない', async () => {
  const secret = `${env.ANTHROPIC_BASE_URL} ${TOKEN} synthetic-body`
  const failures: (() => Promise<Response>)[] = [
    ...[302, 400, 401, 404, 429, 500, 503].map((status) => async () => new Response(secret, { status })),
    async () => Promise.reject(new TypeError(secret)),
    async () => Promise.reject(new DOMException(secret, 'TimeoutError')),
    // 本文の読み取り中の期限切れ
    async () =>
      new Response(
        new ReadableStream({ start: (controller) => controller.error(new DOMException(secret, 'TimeoutError')) })
      ),
    async () => new Response(`<html>${secret}</html>`),
    async () => new Response(''),
    ...[null, [], secret, {}, { data: secret }, { models: {} }, { error: secret }].map(
      (body) => async () => Response.json(body)
    )
  ]
  for (const [index, failure] of failures.entries()) {
    expect(await listGatewayExtractionModels(env, failure), String(index)).toEqual(unavailable)
  }
  expect(logged()).toEqual(failures.map(() => ['[webhook-models] model list is unavailable']))
})

test('10 秒の期限を通信に渡す', async () => {
  const timeout = spyOn(AbortSignal, 'timeout')
  try {
    await listFrom({ data: [] })
    expect(timeout.mock.calls).toEqual([[10_000]])
  } finally {
    timeout.mockRestore()
  }
})

test('GET /admin/bot/models は一覧を no-store で返す', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ data: [{ id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' }, { id: 'other' }] })
  )
  try {
    const response = await botRoutes.request('/admin/bot/models', {}, env)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body: unknown = await response.json()
    expect(body).toEqual({ models: [{ id: 'claude-opus-5-6', displayName: 'Claude Opus 5.6' }, { id: 'other' }] })
    expect(AdminBotModelsResponseSchema.safeParse(body).success).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  } finally {
    fetchSpy.mockRestore()
  }
})

test('GET /admin/bot/models は未設定と取得失敗を 503 で返し、秘密値を出さない', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(`${HOST} ${TOKEN}`))
  try {
    for (const [bindings, error] of [
      [{ ENVIRONMENT: 'prod' }, 'models_not_configured'],
      [env, 'models_unavailable']
    ] as const) {
      const response = await botRoutes.request('/admin/bot/models', {}, bindings)
      expect(response.status).toBe(503)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const body: unknown = await response.json()
      expect(body).toEqual({ error })
      expect(AdminBotModelsErrorSchema.safeParse(body).success).toBe(true)
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(logged())).not.toContain(TOKEN)
    expect(JSON.stringify(logged())).not.toContain(HOST)
  } finally {
    fetchSpy.mockRestore()
  }
})

test('管理者認証が無ければ接続先を呼ばずに 401 を返す', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [] }))
  try {
    const response = await adminRoutes.request('/admin/bot/models', {}, env)
    expect(response.status).toBe(401)
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    fetchSpy.mockRestore()
  }
})
