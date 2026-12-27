import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { CFAuth } from '@api/middleware/cloudflare-access'
import type { Bindings } from '@api/types/bindings'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const AUD = 'test-audience'
const KID = 'test-key'
const { privateKey, publicKey } = await generateKeyPair('RS256')
const { privateKey: otherPrivateKey } = await generateKeyPair('RS256')
const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' }] }

const app = new Hono<{ Bindings: Bindings }>()
app.onError((error, c) => c.json({ message: error.message }, error instanceof HTTPException ? error.status : 500))
app.use('/admin/*', CFAuth)
app.get('/admin/ok', (c) => c.json({ ok: true }))
app.get('/admin/boom', () => {
  throw new Error('handler failure')
})

type TokenOptions = { issuer: string; audience?: string; expiresAt?: string; key?: CryptoKey }
const createToken = ({ issuer, audience = AUD, expiresAt = '5m', key = privateKey }: TokenOptions) =>
  new SignJWT({ email: 'admin@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(key)

// 公開鍵はモジュール内に残るため、テストごとに別のドメインを使って互いに影響させない。
const setup = (name: string) => {
  const domain = `${name}.cloudflareaccess.com`
  const urls: string[] = []
  spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (input: string | URL | Request) => {
        urls.push(input instanceof Request ? input.url : String(input))
        return Response.json(jwks)
      },
      { preconnect: fetch.preconnect }
    )
  )
  const log = spyOn(console, 'error').mockImplementation(() => {})
  const env: Partial<Bindings> = { ENVIRONMENT: 'prod', CF_ACCESS_TEAM_DOMAIN: domain, CF_ACCESS_AUD: AUD }
  const request = (headers: Record<string, string> = {}, path = '/admin/ok', target = env) =>
    app.request(path, { headers }, target)
  return { env, issuer: `https://${domain}`, log, request, urls }
}

afterEach(() => mock.restore())

const misconfigured: [string, Partial<Bindings>][] = [
  ['すべて未設定', {}],
  ['AUD が未設定', { CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com' }],
  ['AUD が空', { CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', CF_ACCESS_AUD: '' }],
  ['AUD が空白だけ', { CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', CF_ACCESS_AUD: '  ' }],
  ['ドメインが未設定', { CF_ACCESS_AUD: AUD }],
  ['ドメインが空', { CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: AUD }],
  ['ドメインにパスを含む', { CF_ACCESS_TEAM_DOMAIN: 'evil.example/path?', CF_ACCESS_AUD: AUD }],
  ['ドメインにユーザー情報を含む', { CF_ACCESS_TEAM_DOMAIN: 'team@evil.example', CF_ACCESS_AUD: AUD }]
]
for (const [name, config] of misconfigured) {
  test(`設定不備（${name}）は通信せずに 500`, async () => {
    const { issuer, request, urls } = setup('misconfigured')
    const token = await createToken({ issuer })
    const target = { ENVIRONMENT: 'prod', ...config }
    for (const [name, value] of [
      ['CF-Access-Jwt-Assertion', token],
      ['Cookie', `CF_Authorization=${token}`]
    ]) {
      const response = await request({ [name]: value }, '/admin/ok', target)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ message: 'Authentication configuration error' })
    }
    // トークンがなければ、設定不備でも 401 で拒否する。
    expect((await request({}, '/admin/ok', target)).status).toBe(401)
    expect(urls).toHaveLength(0)
  })
}

test('ENVIRONMENT が未設定でも認証は省略されない', async () => {
  const { env, request } = setup('no-environment')
  expect((await request({}, '/admin/ok', { ...env, ENVIRONMENT: undefined })).status).toBe(401)
})

test('トークンがなければ通信せずに 401', async () => {
  const { request, urls } = setup('missing-token')
  expect((await request()).status).toBe(401)
  expect((await request({ Cookie: 'other=1; CF_Authorization=' })).status).toBe(401)
  expect(urls).toHaveLength(0)
})

const rejected: [string, Partial<TokenOptions>][] = [
  ['期限切れ', { expiresAt: '-5m' }],
  ['aud 違い', { audience: 'another-audience' }],
  ['iss 違い', { issuer: 'https://another.cloudflareaccess.com' }],
  ['署名鍵違い', { key: otherPrivateKey }]
]
for (const [index, [name, options]] of rejected.entries()) {
  test(`${name}のトークンは 401 で、ログにトークンを残さない`, async () => {
    const { issuer, log, request } = setup(`rejected-${index}`)
    const token = await createToken({ issuer, ...options })
    const response = await request({ 'CF-Access-Jwt-Assertion': token })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ message: 'Invalid or expired token' })
    expect(log).toHaveBeenCalledTimes(1)
    const [message, code] = log.mock.calls[0]
    expect(message).toBe('Access verification failed:')
    expect(String(code)).toMatch(/^ERR_[A-Z_]+$/)
  })
}

test('有効な JWT はヘッダーでも Cookie でも 200', async () => {
  const { issuer, request } = setup('valid')
  const token = await createToken({ issuer })
  expect((await request({ 'CF-Access-Jwt-Assertion': token })).status).toBe(200)
  expect((await request({ Cookie: `other=1; CF_Authorization=${token}` })).status).toBe(200)
})

test('JWKS はリクエストをまたいで 1 回だけ取得する', async () => {
  const { issuer, request, urls } = setup('cached')
  const token = await createToken({ issuer })
  for (const _ of [1, 2, 3]) expect((await request({ 'CF-Access-Jwt-Assertion': token })).status).toBe(200)
  expect(urls).toEqual([`${issuer}/cdn-cgi/access/certs`])
})

test('認証後のハンドラの例外は 401 に化けない', async () => {
  const { issuer, request } = setup('handler-error')
  const token = await createToken({ issuer })
  expect((await request({ 'CF-Access-Jwt-Assertion': token }, '/admin/boom')).status).toBe(500)
})

test('local は設定もトークンもなしで通る', async () => {
  const { request, urls } = setup('local')
  expect((await request({}, '/admin/ok', { ENVIRONMENT: 'local' })).status).toBe(200)
  expect(urls).toHaveLength(0)
})
