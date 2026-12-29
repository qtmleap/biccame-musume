import {
  anthropicMessagesUrl,
  fetchAnthropic,
  isAllowedAnthropicBaseUrl,
  resolveAnthropicCredentials
} from '@api/lib/anthropic-fetch'
import { webhookStageOf } from '@api/services/webhook-failure-stage'
import type { TitleFetcher } from '@api/services/webhook-title'
import type { Bindings } from '@api/types/bindings'
import {
  classifyExtractionHttpError,
  type ExtractionHttpErrorCode,
  type ExtractionHttpErrorDetail,
  extractionHttpErrorCode,
  extractionHttpErrorIdentifiers,
  webhookExceptionName,
  webhookFailureCode
} from '@biccame/shared/domain/webhook-failure'
import {
  type EventExtraction,
  EventExtractionValidationError,
  extractionCharacters,
  extractionStores,
  extractionSystem,
  extractionTool,
  validateEventExtraction
} from '@biccame/shared/event-detect/extraction'
import type { DetectPost } from '@biccame/shared/event-detect/post'
import { DEFAULT_EXTRACTION_MODEL, type ExtractionModel } from '@biccame/shared/schemas/webhook.dto'
import { z } from 'zod'

const MessageSchema = z.object({ content: z.array(z.unknown()) })
const ToolUseSchema = z.object({ type: z.literal('tool_use'), name: z.literal('answer'), input: z.unknown() })
const AnyToolUseSchema = z.object({ type: z.literal('tool_use') })
type ExtractionFailureCode =
  | 'extraction_not_configured'
  | 'extraction_timeout'
  | 'extraction_network_error'
  | 'extraction_invalid_response'
  | 'extraction_missing_tool_result'
  | ExtractionHttpErrorCode

/** 接続先・本文・トークンや生の例外を保存しない、抽出通信の失敗理由。 */
export class WebhookExtractionError extends Error {
  readonly code: ExtractionFailureCode
  constructor(code: ExtractionFailureCode) {
    super(code)
    this.code = code
  }
}

/**
 * last_error とログに残す失敗理由。抽出系は固有コード（extraction_*）のまま。
 * それ以外の例外は processing_failed:<段階>:<例外名> にする。段階は処理の区切りの固定語、例外名はサニタイズ済みのクラス名だけで、
 * メッセージ・スタック・本文・接続先・トークンは含めない（webhook-failure.ts）。
 */
export const webhookProcessingErrorCode = (error: unknown): string =>
  error instanceof WebhookExtractionError || error instanceof EventExtractionValidationError
    ? error.code
    : webhookFailureCode(webhookStageOf(error), webhookExceptionName(error))

const transportFailure = (error: unknown, signal: AbortSignal) =>
  new WebhookExtractionError(
    signal.aborted || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
      ? 'extraction_timeout'
      : 'extraction_network_error'
  )

/** エラー応答の本文を読む上限。分類に要るのは先頭の小さな JSON だけなので、超えたら分類をあきらめる。 */
const MAX_ERROR_BODY_BYTES = 4096
const MAX_ERROR_BODY_CHUNKS = 64

/** 本文を最後まで読む。上限を超えたら undefined。 */
const readChunks = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  chunks: readonly Uint8Array[] = [],
  bytes = 0
): Promise<readonly Uint8Array[] | undefined> => {
  const result = await reader.read()
  if (result.done) return chunks
  const total = bytes + result.value.byteLength
  if (total > MAX_ERROR_BODY_BYTES || chunks.length >= MAX_ERROR_BODY_CHUNKS) return undefined
  return await readChunks(reader, [...chunks, result.value], total)
}

/** 文字の途中で分割されたチャンクも正しくつなぐ。 */
const decodeChunks = (chunks: readonly Uint8Array[]): string => {
  const decoder = new TextDecoder()
  return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
}

/** 残りの本文を捨てる。壊れたストリームでは失敗し、応答しないこともあるため、完了は待たず失敗も無視する。 */
const discardBody = (reader: ReadableStreamDefaultReader<Uint8Array>) => {
  reader.cancel().catch(() => undefined)
}

const readErrorBody = async (body: ReadableStream<Uint8Array>): Promise<string | undefined> => {
  const reader = body.getReader()
  try {
    const chunks = await readChunks(reader)
    if (chunks !== undefined) return decodeChunks(chunks)
    discardBody(reader)
    return undefined
  } catch {
    discardBody(reader)
    return undefined
  }
}

/**
 * HTTP エラーの応答の JSON を読む。
 * 読み取りの失敗・上限超過・JSON 以外は undefined にし、元の HTTP ステータスを別の失敗理由で隠さない。
 */
const readErrorPayload = async (response: Response): Promise<unknown> => {
  if (response.body === null) return undefined
  try {
    const text = await readErrorBody(response.body)
    return text === undefined ? undefined : JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 部分一致で「送った値を含む」とみなす最小の長さ。短い本文がどの識別子にも一致するのを防ぐ。 */
const MIN_PRIVATE_VALUE_LENGTH = 8

/** 応答側が送った値（トークン・接続先・投稿の本文）を識別子の欄へ混ぜて返しても、ログへ残さない。 */
const withoutPrivateValue = (value: string | undefined, privateValues: readonly string[]): string | undefined => {
  if (value === undefined) return undefined
  const target = value.toLowerCase()
  const leaked = privateValues
    .map((entry) => entry.toLowerCase())
    .some((entry) => entry.includes(target) || (entry.length >= MIN_PRIVATE_VALUE_LENGTH && target.includes(entry)))
  return leaked ? undefined : value
}

/**
 * HTTP エラーの応答を固定語に分類し、原因調査に要る識別子だけをログに残す。
 * 本文・エラーメッセージ・接続先・トークン・ヘッダー・投稿の本文は保存もログもしない。
 */
const reportExtractionHttpError = async (
  response: Response,
  model: ExtractionModel,
  privateValues: readonly string[]
): Promise<ExtractionHttpErrorDetail | undefined> => {
  const payload = await readErrorPayload(response)
  const detail = classifyExtractionHttpError(payload)
  const { errorType, errorCode, errorParam } = extractionHttpErrorIdentifiers(payload)
  console.error(
    '[webhook-extraction]',
    JSON.stringify({
      status: response.status,
      model,
      detail,
      errorType: withoutPrivateValue(errorType, privateValues),
      errorCode: withoutPrivateValue(errorCode, privateValues),
      errorParam: withoutPrivateValue(errorParam, privateValues)
    })
  )
  return detail
}

/** 抽出失敗を単一イベントとして扱わない。ツール未呼び出しだけ1回追加し、成功した抽出はDBへ固定する。 */
export const extractWebhookEvents = async (
  env: Pick<Bindings, 'ANTHROPIC_BASE_URL' | 'ANTHROPIC_AUTH_TOKEN' | 'ENVIRONMENT'>,
  post: DetectPost,
  fetcher: TitleFetcher = (url, init) => fetch(url, init),
  model: ExtractionModel = DEFAULT_EXTRACTION_MODEL
): Promise<EventExtraction> => {
  const credentials = await resolveAnthropicCredentials(env)
  // 許可しない接続先は未設定と同じ扱いにし、トークンを送らない
  if (credentials === undefined || !isAllowedAnthropicBaseUrl(credentials.baseUrl, env.ENVIRONMENT))
    throw new WebhookExtractionError('extraction_not_configured')
  const { baseUrl, token } = credentials
  const body = JSON.stringify({
    model,
    max_tokens: 4096,
    system: extractionSystem,
    messages: [
      {
        role: 'user',
        content: JSON.stringify({
          stores: extractionStores(post),
          characters: extractionCharacters(),
          text: post.text,
          quoted: post.quoted,
          screenName: post.screenName,
          createdAt: post.createdAt
        })
      }
    ],
    tools: [extractionTool],
    tool_choice: { type: 'auto' }
  })
  for (const attempt of [0, 1]) {
    const signal = AbortSignal.timeout(30_000)
    const response = await (async () => {
      try {
        return await fetchAnthropic(
          fetcher,
          anthropicMessagesUrl(baseUrl),
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'anthropic-version': '2023-06-01',
              Authorization: `Bearer ${token}`,
              'x-api-key': token
            },
            body,
            signal
          },
          { keepErrorBody: true }
        )
      } catch (error) {
        throw transportFailure(error, signal)
      }
    })()
    if (!response.ok) {
      const detail = await reportExtractionHttpError(response, model, [
        token,
        baseUrl,
        new URL(baseUrl).hostname,
        post.text,
        ...(post.quoted?.text ? [post.quoted.text] : [])
      ])
      throw new WebhookExtractionError(extractionHttpErrorCode(response.status, detail))
    }
    const raw = await (async () => {
      try {
        return await response.json()
      } catch (error) {
        if (error instanceof SyntaxError) throw new WebhookExtractionError('extraction_invalid_response')
        throw transportFailure(error, signal)
      }
    })()
    const message = MessageSchema.safeParse(raw)
    if (!message.success) throw new WebhookExtractionError('extraction_invalid_response')
    const tools = message.data.content.flatMap((entry) => {
      const tool = ToolUseSchema.safeParse(entry)
      return tool.success ? [tool.data.input] : []
    })
    const toolCalls = message.data.content.filter((entry) => AnyToolUseSchema.safeParse(entry).success)
    if (toolCalls.length === 0) {
      if (attempt === 0) continue
      throw new WebhookExtractionError('extraction_missing_tool_result')
    }
    if (tools.length !== 1 || toolCalls.length !== 1) throw new WebhookExtractionError('extraction_invalid_response')
    return validateEventExtraction(post, tools[0])
  }
  throw new WebhookExtractionError('extraction_missing_tool_result')
}
