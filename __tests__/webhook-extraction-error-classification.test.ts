import { expect, test } from 'bun:test'
import {
  classifyExtractionHttpError,
  EXTRACTION_HTTP_ERROR_DETAILS,
  extractionHttpErrorCode,
  extractionHttpErrorIdentifiers,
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

test('不正リクエストのメッセージから、ツールのスキーマと非対応の項目を見分ける', () => {
  for (const [message, detail] of [
    ['tools.0.custom.input_schema: JSON schema is invalid', 'invalid_tool_schema'],
    ["Invalid schema for function 'answer'", 'invalid_tool_schema'],
    ["For 'array' type, property 'uniqueItems' is not supported", 'invalid_tool_schema'],
    // スキーマの語を指す文は、非対応の項目よりスキーマを優先する
    ['tools.0.input_schema.maxItems: Extra inputs are not permitted', 'invalid_tool_schema'],
    ['metadata.foo: Extra inputs are not permitted', 'unsupported_parameter'],
    ["Unsupported parameter: 'max_tokens'", 'unsupported_parameter'],
    ['tool_choice: type "tool" and "any" are not supported for this model.', 'unsupported_parameter'],
    // 既存の分類と、原因を絞れない文は変えない
    ['model is not supported', 'model_not_found'],
    ['tools.0: Input should be valid', 'invalid_request_error'],
    ['messages: at least one message is required', 'invalid_request_error']
  ] as const)
    expect(classifyExtractionHttpError(anthropicError('invalid_request_error', message)), message).toBe(detail)

  for (const code of ['invalid_function_parameters', 'invalid_tool_schema'])
    expect(classifyExtractionHttpError({ error: { type: 'invalid_request_error', code } })).toBe('invalid_tool_schema')
  expect(classifyExtractionHttpError({ error: { type: 'invalid_request_error', code: 'unknown_parameter' } })).toBe(
    'unsupported_parameter'
  )
  // 種類が不正リクエスト以外と分かっているときは、スキーマに触れた文でも上書きしない
  for (const type of ['api_error', 'authentication_error', 'not_found_error'] as const)
    expect(classifyExtractionHttpError(anthropicError(type, 'failed to load input_schema'))).toBe(type)
})

test('識別子は type・code・param だけを、安全な形のときに限って返す', () => {
  expect(
    extractionHttpErrorIdentifiers({
      error: { type: 'invalid_request_error', code: '400', param: 'tools[0].input_schema', message: 'secret' }
    })
  ).toEqual({ errorType: 'invalid_request_error', errorCode: '400', errorParam: 'tools[0].input_schema' })
  const none = { errorType: undefined, errorCode: undefined, errorParam: undefined }
  for (const payload of [
    undefined,
    null,
    'invalid_request_error',
    [],
    {},
    { error: 'invalid_request_error' },
    { error: { type: 'two words', code: 'https://example.test/', param: '限定名刺' } },
    { error: { type: '', code: 400, param: 'x'.repeat(81) } },
    { error: { type: 'line\nbreak', code: 'user@example.test', param: {} } }
  ])
    expect(extractionHttpErrorIdentifiers(payload), JSON.stringify(payload)).toEqual(none)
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
