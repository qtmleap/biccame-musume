/**
 * 処理の失敗理由（last_error）のうち、抽出系の固有コード（extraction_*）以外の例外の形式。
 *   processing_failed:<段階>:<例外名>
 * 接続先・本文・トークンや生の例外を保存しない方針のため、残すのは固定の段階名と、サニタイズした例外名だけ。
 * 例外のメッセージ・スタックは、保存もログも禁止。サーバー（webhook-failure-stage.ts）が作り、画面（webhook-labels.ts）が読む。
 */
export const WEBHOOK_FAILURE_STAGES = [
  'claim',
  'job',
  'item_count',
  'extraction',
  'extraction_save',
  'candidate',
  'detection',
  'prompt_save',
  'linked_event',
  'title',
  'registration',
  'discovery',
  'notification',
  'aggregate',
  'unknown'
] as const

export type WebhookFailureStage = (typeof WEBHOOK_FAILURE_STAGES)[number]

export const WEBHOOK_FAILURE_PREFIX = 'processing_failed'

/** 例外名として残してよい形。収まらない名前は FALLBACK_EXCEPTION_NAME にする。 */
const EXCEPTION_NAME_PATTERN = /^[A-Za-z0-9_.$-]{1,60}$/

export const FALLBACK_EXCEPTION_NAME = 'Error'

/** 例外のクラス名（Error.name）。Error 以外の値や、形が合わない名前は Error にする。メッセージには触れない。 */
export const webhookExceptionName = (error: unknown): string => {
  if (!(error instanceof Error) || typeof error.name !== 'string') return FALLBACK_EXCEPTION_NAME
  return EXCEPTION_NAME_PATTERN.test(error.name) ? error.name : FALLBACK_EXCEPTION_NAME
}

export const webhookFailureCode = (stage: WebhookFailureStage, exceptionName: string): string =>
  `${WEBHOOK_FAILURE_PREFIX}:${stage}:${exceptionName}`

const FAILURE_CODE_PATTERN = /^processing_failed:([a-z_]+):([A-Za-z0-9_.$-]{1,60})$/

/** last_error が processing_failed:<段階>:<例外名> の形なら、段階と例外名を返す。段階が未知、または形が合わないときは null。 */
export const parseWebhookFailureCode = (
  lastError: string
): { stage: WebhookFailureStage; exceptionName: string } | null => {
  const matched = FAILURE_CODE_PATTERN.exec(lastError)
  if (matched === null) return null
  const stage = WEBHOOK_FAILURE_STAGES.find((candidate) => candidate === matched[1])
  return stage === undefined ? null : { stage, exceptionName: matched[2] }
}

/**
 * 抽出の通信が HTTP エラーで返ったときの詳細。last_error は次のどちらかの形になる。
 *   extraction_http_<ステータス>
 *   extraction_http_<ステータス>:<詳細>
 * 応答本文には接続先・トークン・投稿の本文が混ざりうるため、本文の文字列は残さず、ここに並べた固定語への分類だけを残す。
 */
export const EXTRACTION_HTTP_ERROR_DETAILS = [
  'credit_balance_too_low',
  'insufficient_quota',
  'billing_error',
  'model_not_found',
  'context_length_exceeded',
  'invalid_api_key',
  'content_filtered',
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'not_found_error',
  'request_too_large',
  'rate_limit_error',
  'api_error',
  'overloaded_error'
] as const

export type ExtractionHttpErrorDetail = (typeof EXTRACTION_HTTP_ERROR_DETAILS)[number]

export type ExtractionHttpErrorCode =
  | `extraction_http_${number}`
  | `extraction_http_${number}:${ExtractionHttpErrorDetail}`

export const extractionHttpErrorCode = (status: number, detail?: ExtractionHttpErrorDetail): ExtractionHttpErrorCode =>
  detail === undefined ? `extraction_http_${status}` : `extraction_http_${status}:${detail}`

/** 分類に使うメッセージの長さの上限。 */
const MAX_ERROR_MESSAGE_LENGTH = 512

// 応答の値で引くので、constructor や __proto__ が一致しないよう、オブジェクトではなく Map にする。
/** 原因まで特定できる code / type。 */
const SPECIFIC_ERROR_DETAILS = new Map<string, ExtractionHttpErrorDetail>([
  ['credit_balance_too_low', 'credit_balance_too_low'],
  ['insufficient_quota', 'insufficient_quota'],
  ['billing_error', 'billing_error'],
  ['billing_hard_limit_reached', 'billing_error'],
  ['billing_not_active', 'billing_error'],
  ['model_not_found', 'model_not_found'],
  ['context_length_exceeded', 'context_length_exceeded'],
  ['string_above_max_length', 'context_length_exceeded'],
  ['invalid_api_key', 'invalid_api_key'],
  ['content_filtered', 'content_filtered'],
  ['content_filter', 'content_filtered'],
  ['content_policy_violation', 'content_filtered']
])

/** 大まかな種類だけを表す標準の type。 */
const STANDARD_ERROR_DETAILS = new Map<string, ExtractionHttpErrorDetail>([
  ['invalid_request_error', 'invalid_request_error'],
  ['authentication_error', 'authentication_error'],
  ['permission_error', 'permission_error'],
  ['not_found_error', 'not_found_error'],
  ['request_too_large', 'request_too_large'],
  ['rate_limit_error', 'rate_limit_error'],
  ['api_error', 'api_error'],
  ['overloaded_error', 'overloaded_error']
])

/** 種類だけで確定させ、メッセージを読まないもの。例: トークン数に触れたレート制限の文を、文脈長の超過と誤分類しない。 */
const FINAL_STANDARD_DETAILS: ReadonlySet<ExtractionHttpErrorDetail> = new Set<ExtractionHttpErrorDetail>([
  'rate_limit_error',
  'overloaded_error',
  'request_too_large',
  'permission_error'
])

/** メッセージからの絞り込み。上から順に調べ、最初に一致した固定語だけを返す。 */
const MESSAGE_ERROR_DETAILS: readonly { pattern: RegExp; detail: ExtractionHttpErrorDetail }[] = [
  { pattern: /credit balance is too low|insufficient credits?|low credit balance/i, detail: 'credit_balance_too_low' },
  { pattern: /exceeded your current quota|insufficient quota/i, detail: 'insufficient_quota' },
  { pattern: /billing hard limit|billing not active|billing_error|payment required/i, detail: 'billing_error' },
  {
    pattern:
      /model(?:_not_found| not found| does not exist| is not (?:found|supported|available|valid))|invalid model|unknown model|not a valid model/i,
    detail: 'model_not_found'
  },
  {
    pattern:
      /prompt is too long|maximum context length|context length exceeded|exceeds? the (?:maximum )?context|too many tokens|max_tokens must be (?:less than|at most|<=|no more than)|input is too long/i,
    detail: 'context_length_exceeded'
  },
  {
    pattern: /content filtering policy|blocked by content filter|content_policy_violation|safety filter/i,
    detail: 'content_filtered'
  },
  { pattern: /invalid x-api-key|invalid api key|incorrect api key|api key is invalid/i, detail: 'invalid_api_key' }
]

/** Anthropic の not_found_error は、モデルが無いとき「model: <モデル名>」とだけ返す。 */
const MISSING_MODEL_PATTERN = /^model:\s*\S+/i

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const errorKeyword = (value: unknown): string | undefined =>
  typeof value === 'string' ? value.trim().toLowerCase() : undefined

/** 候補を順に引き、最初に見つかった分類を返す。 */
const lookupErrorDetail = (
  details: ReadonlyMap<string, ExtractionHttpErrorDetail>,
  keywords: readonly (string | undefined)[]
): ExtractionHttpErrorDetail | undefined => {
  const found = keywords.find((keyword) => keyword !== undefined && details.has(keyword))
  return found === undefined ? undefined : details.get(found)
}

const classifyErrorMessage = (
  message: string,
  standardDetail: ExtractionHttpErrorDetail | undefined
): ExtractionHttpErrorDetail | undefined => {
  const missingModel = standardDetail === 'not_found_error' && MISSING_MODEL_PATTERN.test(message.trim())
  const matched = MESSAGE_ERROR_DETAILS.find(
    ({ pattern, detail }) => pattern.test(message) || (detail === 'model_not_found' && missingModel)
  )
  return matched?.detail
}

/**
 * HTTP エラーの応答（Anthropic の Messages API と、OpenAI 互換のプロキシの形）を固定語に分類する。分類できなければ undefined。
 * 返すのは EXTRACTION_HTTP_ERROR_DETAILS の値だけで、応答の文字列は一部でも返さない。
 */
export const classifyExtractionHttpError = (payload: unknown): ExtractionHttpErrorDetail | undefined => {
  if (!isRecord(payload)) return undefined
  if (payload.type !== undefined && payload.type !== 'error') return undefined
  const error = payload.error
  if (!isRecord(error)) return undefined
  const rawType = errorKeyword(error.type)
  const rawCode = errorKeyword(error.code)

  const specificDetail = lookupErrorDetail(SPECIFIC_ERROR_DETAILS, [rawCode, rawType])
  if (specificDetail !== undefined) return specificDetail

  const standardFromCode = lookupErrorDetail(STANDARD_ERROR_DETAILS, [rawCode])
  const standardFromType = lookupErrorDetail(STANDARD_ERROR_DETAILS, [rawType])
  if (standardFromCode !== undefined && FINAL_STANDARD_DETAILS.has(standardFromCode)) return standardFromCode
  if (standardFromType !== undefined && FINAL_STANDARD_DETAILS.has(standardFromType)) return standardFromType

  const standardDetail = standardFromType === undefined ? standardFromCode : standardFromType
  if (typeof error.message !== 'string') return standardDetail

  const messageDetail = classifyErrorMessage(error.message.slice(0, MAX_ERROR_MESSAGE_LENGTH), standardDetail)
  return messageDetail === undefined ? standardDetail : messageDetail
}

const EXTRACTION_HTTP_ERROR_PATTERN = /^extraction_http_([1-5]\d{2})(?::([a-z_]+))?$/

/** last_error が extraction_http_<ステータス>[:<詳細>] の形なら、ステータスと詳細（無ければ null）を返す。詳細が未知、または形が合わないときは null。 */
export const parseExtractionHttpErrorCode = (
  lastError: string
): { status: number; detail: ExtractionHttpErrorDetail | null } | null => {
  const matched = EXTRACTION_HTTP_ERROR_PATTERN.exec(lastError)
  if (matched === null) return null
  const status = Number(matched[1])
  if (matched[2] === undefined) return { status, detail: null }
  const detail = EXTRACTION_HTTP_ERROR_DETAILS.find((candidate) => candidate === matched[2])
  return detail === undefined ? null : { status, detail }
}
