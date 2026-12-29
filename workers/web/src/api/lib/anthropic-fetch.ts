// Anthropic Messages API への外向き通信を安全にする共通処理（抽出・タイトル生成・抽出評価）。
// トークンは x-api-key / Authorization で送るため、秘密値の解決・接続先の検査・リダイレクトの遮断をここに集める。

import type { Bindings, SecretValue } from '@api/types/bindings'

/** 通信の差し替え口 */
export type AnthropicFetcher = (url: string, init: RequestInit) => Promise<Response>

/**
 * Worker secret（文字列）と Secrets Store のバインディングのどちらからも値を読む。
 * 未設定・空白だけの値・取得の失敗はすべて undefined にし、呼び出し側で未設定として扱う。
 */
export const resolveSecretValue = async (binding: SecretValue | undefined): Promise<string | undefined> => {
  if (binding === undefined) return undefined
  if (typeof binding === 'string') return binding.trim() === '' ? undefined : binding
  try {
    const value = await binding.get()
    return typeof value === 'string' && value.trim() !== '' ? value : undefined
  } catch {
    // 例外の本文は秘密値を含み得るため、値も例外もログに出さない
    return undefined
  }
}

/** 接続先とトークンを読む。片方でも読めなければ undefined。接続先の検査（isAllowedAnthropicBaseUrl）は呼び出し側で行う。 */
export const resolveAnthropicCredentials = async (
  env: Pick<Bindings, 'ANTHROPIC_BASE_URL' | 'ANTHROPIC_AUTH_TOKEN'>
): Promise<{ baseUrl: string; token: string } | undefined> => {
  const [baseUrl, token] = await Promise.all([
    resolveSecretValue(env.ANTHROPIC_BASE_URL),
    resolveSecretValue(env.ANTHROPIC_AUTH_TOKEN)
  ])
  return baseUrl === undefined || token === undefined ? undefined : { baseUrl, token }
}

// ホスト名の検査だけを行う（Workers では名前解決の結果は検査できない）。
// URL パーサーが 10 進・16 進などの表記を 4 組の 10 進に直すので、IPv4 はこの形だけを見ればよい。
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/
// 「このネットワーク」・private・loopback・link-local（クラウドのメタデータを含む）
const BLOCKED_IPV4 = /^(?:0\.|10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/
// 未指定・loopback・IPv4 射影（::ffff:x）・link-local（fe80::/10）・ULA（fc00::/7）。角括弧を含む表記で照合する
const BLOCKED_IPV6 = /^\[(?:::\]|::1\]|::ffff:|fe[89ab][0-9a-f]:|f[cd][0-9a-f]{2}:)/
const BLOCKED_NAME = /(?:^|\.)localhost$|\.local$|\.internal$/

const isBlockedHost = (hostname: string) => {
  const host = hostname.replace(/\.+$/, '')
  if (host.startsWith('[')) return BLOCKED_IPV6.test(host)
  if (IPV4_LITERAL.test(host)) return BLOCKED_IPV4.test(host)
  return BLOCKED_NAME.test(host)
}

/**
 * トークンを送ってよい接続先かを調べる。local 以外は https の公開ホストだけを通す。
 * local は手元のプロキシを使えるように http と内部アドレスも通す。
 */
export const isAllowedAnthropicBaseUrl = (baseUrl: string, environment: string | undefined): boolean => {
  if (!URL.canParse(baseUrl)) return false
  const url = new URL(baseUrl)
  if (environment === 'local') return url.protocol === 'https:' || url.protocol === 'http:'
  return url.protocol === 'https:' && !isBlockedHost(url.hostname)
}

export const anthropicMessagesUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, '')}/v1/messages`

export const anthropicModelsUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, '')}/v1/models`

/**
 * リダイレクトを追わずに送る（追うと x-api-key が転送先へ渡る）。
 * 失敗応答（3xx を含む）の本文は読まないので、Workers の同時接続枠を占有しないようにここで破棄する。
 */
export const fetchAnthropic = async (
  fetcher: AnthropicFetcher,
  url: string,
  init: RequestInit,
  options: { keepErrorBody?: boolean } = {}
): Promise<Response> => {
  const response = await fetcher(url, { ...init, redirect: 'manual' })
  const isRedirect = response.status >= 300 && response.status < 400
  if (!response.ok && (isRedirect || !options.keepErrorBody)) {
    await response.body?.cancel().catch(() => undefined)
  }
  return response
}
