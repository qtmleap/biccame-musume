import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { verifyToken, verifyTokenOptional } from '@api/lib/token'
import type { Bindings, Variables } from '@api/types/bindings'
import dayjs from 'dayjs'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { sign } from 'hono/jwt'

const SECRET = 'test-only-session-secret'
const claims = (expiresInSeconds = 3600) => ({
  uid: 'account-a',
  exp: dayjs().unix() + expiresInSeconds,
  usr: { display_name: null, thumbnail_url: null }
})

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>()
app.onError((error, c) => c.json({ message: error.message }, error instanceof HTTPException ? error.status : 500))
app.get('/protected', verifyToken, (c) => c.json({ uid: c.get('jwtPayload').uid }))
app.get('/optional', verifyTokenOptional, (c) => c.json({ anonymous: c.get('jwtPayload') === undefined }))

const request = (path: string, token: string | null, env: Partial<Bindings> = { JWT_SECRET_KEY: SECRET }) =>
  app.request(path, { headers: token === null ? {} : { Cookie: `session=${token}` } }, env)

/** 署名部分の先頭文字を必ず別の文字へ変える（末尾の文字は余りビットのため、変えても一致しうる）。 */
const tamperSignature = (token: string): string => {
  const [header, payload, signature] = token.split('.')
  return [header, payload, `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`].join('.')
}

afterEach(() => mock.restore())

test('有効なトークンは通る', async () => {
  const response = await request('/protected', await sign(claims(), SECRET, 'HS256'))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ uid: 'account-a' })
})

const rejected: [string, () => Promise<string>][] = [
  ['期限切れ', () => sign(claims(-60), SECRET, 'HS256')],
  ['署名の改ざん', async () => tamperSignature(await sign(claims(), SECRET, 'HS256'))],
  ['別の秘密鍵', () => sign(claims(), 'another-secret', 'HS256')],
  ['別のアルゴリズム', () => sign(claims(), SECRET, 'HS512')],
  ['JWT でない文字列', async () => 'not-a-jwt'],
  ['中身が壊れた 3 区切り', async () => 'a.b.c']
]
for (const [name, createToken] of rejected) {
  test(`${name}は 401 で、トークンや理由を返さない`, async () => {
    const token = await createToken()
    const response = await request('/protected', token)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ message: 'Unauthorized' })
  })
}

test('署名は正しいがクレームの形が違うトークンは 401', async () => {
  const token = await sign({ sub: 'account-a', exp: dayjs().unix() + 3600 }, SECRET, 'HS256')
  expect((await request('/protected', token)).status).toBe(401)
})

test('Cookie がなければ 401', async () => {
  expect((await request('/protected', null)).status).toBe(401)
})

test('JWT_SECRET_KEY が未設定なら 500', async () => {
  const token = await sign(claims(), SECRET, 'HS256')
  for (const env of [{}, { JWT_SECRET_KEY: '' }]) {
    expect((await request('/protected', token, env)).status).toBe(500)
  }
})

test('任意認証は期限切れでも匿名で通し、トークンをログに残さない', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const token = await sign(claims(-60), SECRET, 'HS256')
  const response = await request('/optional', token)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ anonymous: true })
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain(token)
})
