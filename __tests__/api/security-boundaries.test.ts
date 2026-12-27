import { afterEach, expect, mock, spyOn, test } from 'bun:test'

// index.ts は Durable Object を re-export する。ほかのテストも同じモジュールを使うため、実物と同じく ctx と env を保持する。
mock.module('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      protected ctx: unknown,
      protected env: unknown
    ) {}
  }
}))
const { default: worker } = await import('../../workers/web/src/index')
const { Hono } = await import('hono')

const LOCAL_ORIGIN = 'http://localhost:15175'
const PROD_ORIGIN = 'https://biccame-musume.com'
const prod = { ENVIRONMENT: 'prod', ORIGIN_ALLOWLIST: PROD_ORIGIN }
const local = { ENVIRONMENT: 'local', ORIGIN_ALLOWLIST: '' }

// worker.fetch は完全な Bindings を要求するため、必要な値だけを渡せる Hono の request 経由で呼ぶ。
const app = new Hono().mount('/', worker.fetch)
const request = (path: string, init: RequestInit, env: Record<string, string>) =>
  app.request(`${PROD_ORIGIN}${path}`, init, env)

const preflight = (origin: string, env: Record<string, string>) =>
  request(
    '/api/version',
    { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } },
    env
  )

const captureProxy = (response = () => new Response('ok')) => {
  const requests: Request[] = []
  const signals: number[] = []
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    signals.push(ms)
    return timeout(ms)
  })
  spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push(new Request(input, init))
        return response()
      },
      { preconnect: fetch.preconnect }
    )
  )
  return { requests, signals }
}

afterEach(() => mock.restore())

test('本番は localhost の CORS を許可しない', async () => {
  for (const origin of [
    LOCAL_ORIGIN,
    'http://127.0.0.1:15175',
    'https://evil.example',
    `${PROD_ORIGIN}.evil.example`
  ]) {
    expect((await preflight(origin, prod)).headers.get('Access-Control-Allow-Origin')).toBeNull()
  }
})

test('本番は許可リストのオリジンだけを資格情報つきで許可する', async () => {
  const response = await preflight(PROD_ORIGIN, prod)
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(PROD_ORIGIN)
  expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true')
})

test('ローカルは localhost の CORS を許可する', async () => {
  const response = await preflight(LOCAL_ORIGIN, local)
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(LOCAL_ORIGIN)
})

test('認証プロキシは資格情報を転送せず、安全なヘッダーだけを渡す', async () => {
  const { requests, signals } = captureProxy()
  const response = await request(
    '/__/auth/handler?apiKey=demo',
    {
      headers: {
        Accept: 'text/html',
        'Accept-Language': 'ja',
        'User-Agent': 'test-agent',
        Referer: `${PROD_ORIGIN}/`,
        Cookie: 'session=secret; CF_Authorization=secret',
        Authorization: 'Bearer secret',
        'CF-Access-Jwt-Assertion': 'secret',
        'CF-Access-Authenticated-User-Email': 'secret@example.com',
        'X-Unknown': 'secret'
      }
    },
    prod
  )
  expect(response.status).toBe(200)
  expect(requests).toHaveLength(1)
  const [sent] = requests
  expect(sent.url).toBe('https://biccame-musume.firebaseapp.com/__/auth/handler?apiKey=demo')
  expect(sent.redirect).toBe('manual')
  expect(signals).toEqual([15_000])
  expect(Object.fromEntries(sent.headers)).toEqual({
    accept: 'text/html',
    'accept-language': 'ja',
    'user-agent': 'test-agent',
    referer: `${PROD_ORIGIN}/`
  })
})

test('認証プロキシは POST の本文と Content-Type を転送する', async () => {
  const { requests } = captureProxy()
  const response = await request(
    '/__/auth/handler',
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'state=abc' },
    prod
  )
  expect(response.status).toBe(200)
  expect(requests[0].method).toBe('POST')
  expect(requests[0].headers.get('content-type')).toBe('application/x-www-form-urlencoded')
  expect(await requests[0].text()).toBe('state=abc')
})

test('認証プロキシは上流のリダイレクトを追わずに返す', async () => {
  const location = 'https://accounts.google.com/o/oauth2/auth'
  const { requests } = captureProxy(() => new Response(null, { status: 302, headers: { Location: location } }))
  const response = await request('/__/auth/handler', {}, prod)
  expect(response.status).toBe(302)
  expect(response.headers.get('Location')).toBe(location)
  expect(requests).toHaveLength(1)
})

test('認証プロキシは GET / HEAD / POST 以外を 405 で拒否し、上流へ送らない', async () => {
  const { requests } = captureProxy()
  for (const method of ['DELETE', 'PUT', 'PATCH']) {
    const response = await request('/__/auth/handler', { method }, prod)
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD, POST')
  }
  expect(requests).toHaveLength(0)
  expect((await request('/__/auth/handler', { method: 'HEAD' }, prod)).status).toBe(200)
  expect(requests[0].method).toBe('HEAD')
})
