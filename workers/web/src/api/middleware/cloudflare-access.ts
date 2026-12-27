import type { Context, Next } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { z } from 'zod'

type Bindings = {
  CF_ACCESS_TEAM_DOMAIN: string
  CF_ACCESS_AUD: string
  ENVIRONMENT?: string
}

/** 設定漏れを実行時に検出する。audience が未設定だと jwtVerify は aud を検証しないため、必ず先に弾く。 */
const AccessConfigSchema = z.object({
  CF_ACCESS_TEAM_DOMAIN: z
    .string()
    .nonempty()
    .regex(/^[a-z0-9.-]+$/i),
  CF_ACCESS_AUD: z.string().trim().nonempty()
})

type RemoteJWKSet = ReturnType<typeof createRemoteJWKSet>

/** isolate 内で公開鍵を使い回す。リクエストごとに作ると、毎回 JWKS を取得してしまう。 */
const jwksByUrl = new Map<string, RemoteJWKSet>()

const getRemoteJWKSet = (jwksUrl: string): RemoteJWKSet => {
  const cached = jwksByUrl.get(jwksUrl)
  if (cached !== undefined) return cached
  const jwks = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 5_000, cooldownDuration: 30_000 })
  jwksByUrl.set(jwksUrl, jwks)
  return jwks
}

/**
 * Cloudflare Access JWT を署名検証する。 payload の内容は CFAuth では参照しないため
 * 戻り値は持たず、 検証失敗時のみ jwtVerify が throw する。
 */
const verifyJWT = async (token: string, teamDomain: string, audience: string): Promise<void> => {
  await jwtVerify(token, getRemoteJWKSet(`https://${teamDomain}/cdn-cgi/access/certs`), {
    issuer: `https://${teamDomain}`,
    audience
  })
}

/** ログに残してよい識別子だけを取り出す。メッセージにはトークンやクレームの値が入りうる。 */
const safeErrorCode = (error: unknown): string => {
  if (error instanceof errors.JOSEError) return error.code
  return error instanceof Error ? error.name : 'UnknownError'
}

/**
 * Cloudflare Access 認証ミドルウェア（必須）
 * 未認証・検証失敗は 401、設定不備は 500 を返す
 */
export const CFAuth = async <T extends Bindings>(c: Context<{ Bindings: T }>, next: Next) => {
  if (c.env.ENVIRONMENT === 'local') {
    console.log('[Dev] Cloudflare Access check skipped for development environment')
    await next()
    return
  }

  const headerToken = c.req.header('CF-Access-Jwt-Assertion')
  const token = headerToken ? headerToken : getCookie(c, 'CF_Authorization')
  if (!token) {
    throw new HTTPException(401, { message: 'Authorization required' })
  }

  // 設定が欠けていれば、通信も検証もせずに拒否する。
  const config = AccessConfigSchema.safeParse(c.env)
  if (!config.success) {
    console.error('Access configuration is missing or invalid')
    throw new HTTPException(500, { message: 'Authentication configuration error' })
  }

  try {
    await verifyJWT(token, config.data.CF_ACCESS_TEAM_DOMAIN, config.data.CF_ACCESS_AUD)
  } catch (error) {
    console.error('Access verification failed:', safeErrorCode(error))
    throw new HTTPException(401, { message: 'Invalid or expired token' })
  }
  // 後続ハンドラの例外を認証エラーに化けさせないよう、検証の try の外で呼ぶ。
  await next()
}
