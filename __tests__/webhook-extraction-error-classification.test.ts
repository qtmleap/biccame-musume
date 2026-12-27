import { expect, test } from 'bun:test'
import {
  classifyExtractionHttpError,
  EXTRACTION_HTTP_ERROR_DETAILS,
  extractionHttpErrorCode,
  parseExtractionHttpErrorCode
} from '@biccame/shared/domain/webhook-failure'

const anthropicError = (type: string, message: string) => ({ type: 'error', error: { type, message } })

test('HTTPエラーの分類は固定語だけを返す', () => {
  // code・type の完全一致。前後の空白と大文字小文字は無視する
  for (const [value, detail] of [
    ['billing_hard_limit_reached', 'billing_error'],
    ['billing_not_active', 'billing_error'],
    ['string_above_max_length', 'context_length_exceeded'],
    ['content_filter', 'content_filtered'],
    ['content_policy_violation', 'content_filtered'],
    [' Invalid_API_Key ', 'invalid_api_key']
  ] as const) {
    expect(classifyExtractionHttpError({ error: { code: value } }), value).toBe(detail)
    expect(classifyExtractionHttpError({ error: { type: value } }), value).toBe(detail)
  }
  for (const detail of EXTRACTION_HTTP_ERROR_DETAILS)
    expect(classifyExtractionHttpError({ error: { type: detail } })).toBe(detail)
  // 種類だけで確定するものは、メッセージで上書きしない
  for (const type of ['rate_limit_error', 'overloaded_error', 'request_too_large', 'permission_error'] as const)
    expect(classifyExtractionHttpError(anthropicError(type, 'prompt is too long'))).toBe(type)
  // 汎用的な type より確定的な code を優先し、トークン数に触れるレート制限文を文脈長超過にしない
  expect(
    classifyExtractionHttpError({
      error: { type: 'invalid_request_error', code: 'rate_limit_error', message: 'Too many tokens per minute' }
    })
  ).toBe('rate_limit_error')
  // max_tokens の下限エラーは文脈長超過と誤分類しない
  expect(
    classifyExtractionHttpError(anthropicError('invalid_request_error', 'max_tokens must be greater than 0'))
  ).toBe('invalid_request_error')
  expect(classifyExtractionHttpError(anthropicError('invalid_request_error', 'max_tokens must be at most 4096'))).toBe(
    'context_length_exceeded'
  )
  // type が未知でもメッセージから分類する。先頭 512 文字より後ろは読まない
  expect(classifyExtractionHttpError({ error: { message: 'Incorrect API key provided' } })).toBe('invalid_api_key')
  expect(
    classifyExtractionHttpError({ error: { message: `${'x'.repeat(512)} Incorrect API key provided` } })
  ).toBeUndefined()
  // 「model: 名前」は not_found_error のときだけモデル不明とみなす
  expect(classifyExtractionHttpError(anthropicError('invalid_request_error', 'model: claude-haiku-5-5'))).toBe(
    'invalid_request_error'
  )
})

test('想定した形でない応答は分類しない', () => {
  const error = { type: 'invalid_request_error', message: 'credit balance is too low' }
  for (const payload of [
    undefined,
    null,
    'invalid_request_error',
    400,
    [],
    [{ error }],
    {},
    error,
    { error: null },
    { error: [error] },
    { type: 'message', error },
    { type: null, error },
    { error: { type: 1, code: {}, message: ['credit balance is too low'] } },
    { error: { type: '__proto__', code: 'hasOwnProperty' } }
  ])
    expect(classifyExtractionHttpError(payload), JSON.stringify(payload)).toBeUndefined()
})

test('HTTPエラーのコードは作った形のまま読み戻せる', () => {
  expect(extractionHttpErrorCode(503)).toBe('extraction_http_503')
  expect(parseExtractionHttpErrorCode('extraction_http_503')).toEqual({ status: 503, detail: null })
  for (const detail of EXTRACTION_HTTP_ERROR_DETAILS)
    expect(parseExtractionHttpErrorCode(extractionHttpErrorCode(400, detail))).toEqual({ status: 400, detail })
})

test('HTTPエラーのコードとして不正な値は読まない', () => {
  for (const value of [
    'extraction_http_999',
    'extraction_http_099',
    'extraction_http_40',
    'extraction_http_4000',
    'extraction_http_400:',
    'extraction_http_400:forged_detail',
    'extraction_http_400:constructor',
    'extraction_http_400:credit_balance_too_low:extra',
    ' extraction_http_400',
    'extraction_timeout',
    'processing_failed:extraction:Error',
    ''
  ])
    expect(parseExtractionHttpErrorCode(value), value).toBeNull()
})
