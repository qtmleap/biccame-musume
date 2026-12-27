import { expect, mock, test } from 'bun:test'
import routes from '@api/routes/me'
import { sign } from 'hono/jwt'

const SECRET = 'test-secret'
const ALLOWED = 'https://biccame-musume.com'
const claims = { uid: 'user-1', usr: { display_name: null, thumbnail_url: null } }

const connect = async (origin: string | undefined, ENVIRONMENT: string | undefined = 'prod') => {
  const upgrade = mock(async () => new Response('upgraded'))
  const session = await sign(claims, SECRET, 'HS256')
  const headers = new Headers({ Upgrade: 'websocket', Cookie: `session=${session}` })
  if (origin !== undefined) headers.set('Origin', origin)
  const response = await routes.request(
    '/me/ws',
    { headers },
    {
      ENVIRONMENT,
      ORIGIN_ALLOWLIST: ALLOWED,
      JWT_SECRET_KEY: SECRET,
      USER_PUSH: { idFromName: (name: string) => name, get: () => ({ fetch: upgrade }) }
    }
  )
  return { response, upgrade }
}

for (const origin of [
  'https://evil.example',
  `${ALLOWED}.evil.example`,
  'http://biccame-musume.com',
  'http://localhost:15175',
  'null',
  undefined
]) {
  test(`disallowed_origin_is_rejected_with_a_valid_session: ${origin}`, async () => {
    const { response, upgrade } = await connect(origin)
    expect(response.status).toBe(403)
    expect(upgrade).not.toHaveBeenCalled()
  })
}

test('allowed_origin_reaches_the_durable_object', async () => {
  const { response, upgrade } = await connect(ALLOWED)
  expect(response.status).toBe(200)
  expect(upgrade).toHaveBeenCalledTimes(1)
})

test('allowed_origin_still_requires_a_session', async () => {
  const response = await routes.request(
    '/me/ws',
    { headers: { Upgrade: 'websocket', Origin: ALLOWED } },
    { ENVIRONMENT: 'prod', ORIGIN_ALLOWLIST: ALLOWED, JWT_SECRET_KEY: SECRET }
  )
  expect(response.status).toBe(401)
})

test('local_accepts_any_host_name', async () => {
  expect((await connect('https://machine.example.ts.net:15175', 'local')).response.status).toBe(200)
})
