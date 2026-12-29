import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { extractWebhookEvents, webhookProcessingErrorCode } from '@api/services/webhook-extraction'
import type { TitleFetcher } from '@api/services/webhook-title'
import { extractionTool } from '@biccame/shared/event-detect/extraction'
import type { DetectPost } from '@biccame/shared/event-detect/post'
import { DEFAULT_EXTRACTION_MODEL } from '@biccame/shared/schemas/webhook.dto'

const env = {
  ANTHROPIC_BASE_URL: 'https://synthetic-model.example.test/',
  ANTHROPIC_AUTH_TOKEN: 'synthetic-private-token'
}
const post: DetectPost = {
  id: '2109221721773576490',
  text: '本日から限定名刺をどなたでも配布します。',
  screenName: 'bic_akiba',
  kind: 'original',
  createdAt: '2026-10-11T00:00:00Z',
  url: 'https://x.com/bic_akiba/status/2109221721773576490',
  media: []
}
const toolResponse = (input: unknown) => Response.json({ content: [{ type: 'tool_use', name: 'answer', input }] })
const validInput = { events: [{ item: '限定名刺', stores: ['akiba'], characterIds: [], evidence: [post.text] }] }

const logged: string[] = []
const consoleSpies: ReturnType<typeof spyOn>[] = []
beforeEach(() => {
  logged.length = 0
  consoleSpies.push(
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    })
  )
})
afterEach(() => {
  for (const spy of consoleSpies.splice(0)) spy.mockRestore()
})

/** ログの1行を、接頭辞を確かめてから JSON として読む。 */
const loggedDetails = (): unknown[] =>
  logged.map((line) => {
    expect(line.startsWith('[webhook-extraction] ')).toBe(true)
    return JSON.parse(line.slice('[webhook-extraction] '.length))
  })

/** 失敗理由へ漏れてはいけない値をすべて並べた文字列。 */
const leaky = `${env.ANTHROPIC_AUTH_TOKEN} ${env.ANTHROPIC_BASE_URL} ${post.text}`
const anthropicError = (type: string, message: string) => ({ type: 'error', error: { type, message } })
const failWith =
  (status: number, payload: unknown): TitleFetcher =>
  async () =>
    Response.json(payload, { status })
const encode = (text: string) => new TextEncoder().encode(text)
const creditError = JSON.stringify(anthropicError('invalid_request_error', 'Your credit balance is too low'))

const cases: { name: string; code: string; fetcher: TitleFetcher }[] = [
  // Anthropic の Messages API の形。どのメッセージにも秘密の値を混ぜ、分類できた場合も漏れないことを確かめる
  {
    name: 'Anthropicの残高不足',
    code: 'extraction_http_400:credit_balance_too_low',
    fetcher: failWith(
      400,
      anthropicError('invalid_request_error', `Your credit balance is too low to access the Anthropic API. ${leaky}`)
    )
  },
  {
    name: 'Anthropicの文脈長の超過',
    code: 'extraction_http_400:context_length_exceeded',
    fetcher: failWith(
      400,
      anthropicError('invalid_request_error', `prompt is too long: 210000 tokens > 200000 maximum ${leaky}`)
    )
  },
  {
    name: 'Anthropicのコンテンツフィルター',
    code: 'extraction_http_400:content_filtered',
    fetcher: failWith(
      400,
      anthropicError('invalid_request_error', `Output blocked by content filtering policy ${leaky}`)
    )
  },
  {
    name: 'Anthropicの原因を絞れない不正リクエスト',
    code: 'extraction_http_400:invalid_request_error',
    fetcher: failWith(400, anthropicError('invalid_request_error', `tools.0: Input should be valid ${leaky}`))
  },
  {
    name: 'Anthropicのツールのスキーマの拒否',
    code: 'extraction_http_400:invalid_tool_schema',
    fetcher: failWith(
      400,
      anthropicError('invalid_request_error', `tools.0.custom.input_schema: JSON schema is invalid ${leaky}`)
    )
  },
  {
    name: 'Anthropicの非対応の項目',
    code: 'extraction_http_400:unsupported_parameter',
    fetcher: failWith(
      400,
      anthropicError('invalid_request_error', `metadata.foo: Extra inputs are not permitted ${leaky}`)
    )
  },
  {
    name: 'Anthropicのモデル名だけのnot_found_error',
    code: 'extraction_http_404:model_not_found',
    fetcher: failWith(404, anthropicError('not_found_error', 'model: claude-haiku-5-5'))
  },
  {
    name: 'Anthropicのモデル以外のnot_found_error',
    code: 'extraction_http_404:not_found_error',
    fetcher: failWith(404, anthropicError('not_found_error', `Not Found ${leaky}`))
  },
  {
    name: 'Anthropicの不正なAPIキー',
    code: 'extraction_http_401:invalid_api_key',
    fetcher: failWith(401, anthropicError('authentication_error', `invalid x-api-key ${leaky}`))
  },
  {
    name: 'トークン数に触れたレート制限を文脈長の超過にしない',
    code: 'extraction_http_429:rate_limit_error',
    fetcher: failWith(
      429,
      anthropicError('rate_limit_error', `Too many tokens: this would exceed the maximum context length ${leaky}`)
    )
  },
  {
    name: 'Anthropicの過負荷',
    code: 'extraction_http_529:overloaded_error',
    fetcher: failWith(529, anthropicError('overloaded_error', `Overloaded ${leaky}`))
  },
  // OpenAI 互換のプロキシの形（外側の type が無い）
  {
    name: 'プロキシのcodeをtypeより優先する',
    code: 'extraction_http_404:model_not_found',
    fetcher: failWith(404, { error: { type: 'invalid_request_error', code: 'model_not_found', message: leaky } })
  },
  {
    name: 'プロキシの利用枠の不足',
    code: 'extraction_http_429:insufficient_quota',
    fetcher: failWith(429, { error: { type: 'insufficient_quota', code: 'insufficient_quota', message: leaky } })
  },
  {
    name: 'codeがnullでもメッセージから請求の上限を分類する',
    code: 'extraction_http_400:billing_error',
    fetcher: failWith(400, {
      error: { type: 'invalid_request_error', code: null, message: `Billing hard limit has been reached ${leaky}` }
    })
  },
  // 応答側が値を偽装・混入しても、固定語以外は残さない
  {
    name: 'typeとcodeへ混入した秘密の値を捨てる',
    code: 'extraction_http_400',
    fetcher: failWith(400, {
      type: 'error',
      error: { type: env.ANTHROPIC_AUTH_TOKEN, code: env.ANTHROPIC_BASE_URL, message: leaky }
    })
  },
  {
    name: 'プロトタイプのキーに一致させない',
    code: 'extraction_http_400',
    fetcher: failWith(400, { error: { type: 'constructor', code: 'toString', message: '__proto__' } })
  },
  {
    name: 'オブジェクトでないerrorは分類しない',
    code: 'extraction_http_400',
    fetcher: failWith(400, { error: 'invalid_request_error' })
  },
  {
    name: '本文の無いHTTPエラー',
    code: 'extraction_http_500',
    fetcher: async () => new Response(null, { status: 500 })
  },
  {
    name: '上限バイト数を超えた本文は分類しない',
    code: 'extraction_http_400',
    fetcher: failWith(400, anthropicError('invalid_request_error', `credit balance is too low ${'x'.repeat(4096)}`))
  },
  {
    name: '文字数は上限内でもUTF-8のバイト数で超えた本文は分類しない',
    code: 'extraction_http_400',
    fetcher: failWith(400, anthropicError('invalid_request_error', `credit balance is too low ${'あ'.repeat(1400)}`))
  },
  {
    name: 'HTTPのステータスだけを残す',
    code: 'extraction_http_401',
    fetcher: async () => new Response(`${env.ANTHROPIC_AUTH_TOKEN} ${post.text}`, { status: 401 })
  },
  {
    name: 'ネットワークの生の例外を捨てる',
    code: 'extraction_network_error',
    fetcher: async () => {
      throw new Error(`${env.ANTHROPIC_BASE_URL} ${env.ANTHROPIC_AUTH_TOKEN} ${post.text}`)
    }
  },
  {
    name: 'タイムアウトを区別する',
    code: 'extraction_timeout',
    fetcher: async () => {
      throw new DOMException(`${env.ANTHROPIC_AUTH_TOKEN} ${post.text}`, 'TimeoutError')
    }
  },
  {
    name: '不正JSONの応答本文を捨てる',
    code: 'extraction_invalid_response',
    fetcher: async () => new Response(`${env.ANTHROPIC_AUTH_TOKEN} ${post.text}`)
  },
  {
    name: '不正な応答形を区別する',
    code: 'extraction_invalid_response',
    fetcher: async () => Response.json({ error: env.ANTHROPIC_AUTH_TOKEN })
  },
  {
    name: '不正な候補を区別する',
    code: 'extraction_invalid_response',
    fetcher: async () => toolResponse({ events: 'invalid' })
  },
  {
    name: '根拠の創作を区別する',
    code: 'extraction_invalid_evidence',
    fetcher: async () =>
      toolResponse({ events: [{ item: '限定名刺', stores: [], characterIds: [], evidence: ['創作した条件'] }] })
  },
  {
    name: '対象外の店舗を区別する',
    code: 'extraction_invalid_store',
    fetcher: async () =>
      toolResponse({
        events: [{ item: '限定名刺', stores: ['synthetic-invalid-store'], characterIds: [], evidence: [post.text] }]
      })
  },
  {
    name: '複数ツールの応答は再試行しない',
    code: 'extraction_invalid_response',
    fetcher: async () =>
      Response.json({
        content: [
          { type: 'tool_use', name: 'answer', input: validInput },
          { type: 'tool_use', name: 'answer', input: validInput }
        ]
      })
  },
  {
    name: '異なるツールの応答は再試行しない',
    code: 'extraction_invalid_response',
    fetcher: async () => Response.json({ content: [{ type: 'tool_use', name: 'other', input: validInput }] })
  }
]

for (const scenario of cases) {
  test(`抽出失敗: ${scenario.name}`, async () => {
    const calls: string[] = []
    try {
      await extractWebhookEvents(env, post, async (url, init) => {
        calls.push(url)
        return scenario.fetcher(url, init)
      })
      throw new Error('Expected extraction failure')
    } catch (error) {
      const code = webhookProcessingErrorCode(error)
      expect(code).toBe(scenario.code)
      expect(code).not.toContain(env.ANTHROPIC_AUTH_TOKEN)
      expect(code).not.toContain(env.ANTHROPIC_BASE_URL)
      expect(code).not.toContain(post.text)
    }
    expect(calls).toHaveLength(1)
    // HTTP の失敗だけを1行残し、送った値はどの欄にも残さない
    expect(logged).toHaveLength(scenario.code.startsWith('extraction_http_') ? 1 : 0)
    for (const secret of [env.ANTHROPIC_AUTH_TOKEN, 'synthetic-model.example.test', post.text])
      expect(logged.join('\n')).not.toContain(secret)
  })
}

test('HTTPエラーのログは固定の欄と識別子だけを残す', async () => {
  const response = Response.json(
    {
      error: {
        type: 'invalid_request_error',
        code: 'invalid_function_parameters',
        param: 'tools[0].function.parameters',
        message: `Invalid schema for function 'answer' ${leaky}`
      }
    },
    { status: 400, headers: { 'x-private-header': 'synthetic-private-header' } }
  )
  await expect(extractWebhookEvents(env, post, async () => response, 'claude-opus-5-6')).rejects.toThrow(
    'extraction_http_400:invalid_tool_schema'
  )
  expect(loggedDetails()).toEqual([
    {
      status: 400,
      model: 'claude-opus-5-6',
      detail: 'invalid_tool_schema',
      errorType: 'invalid_request_error',
      errorCode: 'invalid_function_parameters',
      errorParam: 'tools[0].function.parameters'
    }
  ])
})

test('識別子の形をした秘密の値や投稿の本文も、ログの欄から落とす', async () => {
  const asciiPost: DetectPost = { ...post, text: 'Limited_card giveaway' }
  for (const error of [
    { type: env.ANTHROPIC_AUTH_TOKEN, code: 'synthetic-model.example.test', param: 'Limited_card' },
    { type: `key.${env.ANTHROPIC_AUTH_TOKEN}`, code: env.ANTHROPIC_AUTH_TOKEN.toUpperCase(), param: 'private-token' },
    { type: env.ANTHROPIC_BASE_URL, code: 'two words', param: 'x'.repeat(81) },
    { type: 1, code: null, param: ['tools'] }
  ]) {
    logged.length = 0
    await expect(
      extractWebhookEvents(env, asciiPost, async () => Response.json({ error }, { status: 400 }))
    ).rejects.toThrow('extraction_http_400')
    expect(loggedDetails()).toEqual([{ status: 400, model: DEFAULT_EXTRACTION_MODEL }])
  }
})

test('送信するツールのスキーマには、どの接続先でも通る語だけを使う', async () => {
  const bodies: string[] = []
  await extractWebhookEvents(env, post, async (_url, init) => {
    bodies.push(String(init.body))
    return toolResponse(validInput)
  })
  const { tools } = JSON.parse(bodies[0])
  expect(tools).toEqual([extractionTool])
  // properties の直下は項目名なので、スキーマの語としては数えない
  const keywords = (schema: object): string[] =>
    Object.entries(schema).flatMap(([key, value]) => [
      key,
      ...(key === 'properties' ? Object.values(value).flatMap((entry) => keywords(Object(entry))) : []),
      ...(key === 'items' ? keywords(value) : [])
    ])
  expect([...new Set(keywords(extractionTool.input_schema))].sort()).toEqual([
    'additionalProperties',
    'enum',
    'items',
    'properties',
    'required',
    'type'
  ])
})

test('スキーマから外した件数・長さ・重複の制約は、受信後の検証で拒否する', async () => {
  const [event] = validInput.events
  for (const [events, code] of [
    [Array.from({ length: 21 }, () => event), 'extraction_invalid_response'],
    [[{ ...event, item: 'あ'.repeat(201) }], 'extraction_invalid_response'],
    [[{ ...event, evidence: [] }], 'extraction_invalid_response'],
    [[{ ...event, evidence: Array.from({ length: 21 }, () => post.text) }], 'extraction_invalid_response'],
    [[{ ...event, stores: ['akiba', 'akiba'] }], 'extraction_invalid_store'],
    [[{ ...event, characterIds: ['akiba', 'akiba'] }], 'extraction_invalid_store']
  ] as const) {
    const failed = await extractWebhookEvents(env, post, async () => toolResponse({ events })).catch(
      (error: unknown) => error
    )
    expect(webhookProcessingErrorCode(failed)).toBe(code)
  }
})

/** chunks を順に返す本文の応答。取り消しを記録し、onEnd が無ければ最後で閉じる。 */
const streamed = (chunks: Uint8Array[], onEnd?: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => {
  const cancellations: string[] = []
  const pending = [...chunks]
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      const chunk = pending.shift()
      if (chunk !== undefined) controller.enqueue(chunk)
      else if (onEnd === undefined) controller.close()
      else onEnd(controller)
    },
    cancel: () => {
      cancellations.push('cancel')
    }
  })
  return { cancellations, response: new Response(stream, { status: 400 }) }
}

const failureCode = async (response: Response): Promise<string> => {
  try {
    await extractWebhookEvents(env, post, async () => response)
  } catch (error) {
    return webhookProcessingErrorCode(error)
  }
  throw new Error('Expected extraction failure')
}

test('エラー本文はちょうど上限のバイト数まで分類し、1バイトでも超えたら読み取りを取り消す', async () => {
  const atLimit = encode(creditError.padEnd(4096))
  expect(atLimit.byteLength).toBe(4096)
  expect(await failureCode(streamed([atLimit]).response)).toBe('extraction_http_400:credit_balance_too_low')

  const over = streamed([atLimit, encode(' '), encode(' ')])
  expect(await failureCode(over.response)).toBe('extraction_http_400')
  expect(over.cancellations).toEqual(['cancel'])
})

test('エラー本文のチャンク数にも上限があり、超えたら読み取りを取り消す', async () => {
  const padding = (count: number) => Array.from({ length: count }, () => encode(' '))
  expect(await failureCode(streamed([encode(creditError), ...padding(63)]).response)).toBe(
    'extraction_http_400:credit_balance_too_low'
  )
  const over = streamed([encode(creditError), ...padding(80)])
  expect(await failureCode(over.response)).toBe('extraction_http_400')
  expect(over.cancellations).toEqual(['cancel'])
})

test('文字の途中で分かれたチャンクもつないで分類する', async () => {
  const bytes = encode(JSON.stringify(anthropicError('invalid_request_error', '残高 credit balance is too low')))
  const middle = bytes.findIndex((byte) => byte > 0x7f) + 1
  expect(await failureCode(streamed([bytes.slice(0, middle), bytes.slice(middle)]).response)).toBe(
    'extraction_http_400:credit_balance_too_low'
  )
})

test('エラー本文の読み取り中の失敗は、生の例外を捨ててHTTPのステータスだけを残す', async () => {
  const broken = streamed([encode(creditError)], (controller) => controller.error(new Error(leaky)))
  expect(await failureCode(broken.response)).toBe('extraction_http_400')
})

test('読み取り済みの本文でも、HTTPのステータスを別の失敗理由で隠さない', async () => {
  const response = new Response(creditError, { status: 400 })
  await response.text()
  expect(await failureCode(response)).toBe('extraction_http_400')
})

test('同じ原文範囲の完全重複は通信を増やさず1候補に戻す', async () => {
  const calls: string[] = []
  const extracted = await extractWebhookEvents(env, post, async (url) => {
    calls.push(url)
    return toolResponse({ events: [validInput.events[0], validInput.events[0]] })
  })
  expect(extracted).toEqual(validInput)
  expect(calls).toHaveLength(1)
})

test('モデルは省略すると既定値、4番目の引数を渡すとその値を送る。ツール未呼び出しの再試行でも変えない', async () => {
  const models: unknown[] = []
  const fetcher: TitleFetcher = async (_url, init) => {
    models.push(JSON.parse(String(init.body)).model)
    // 各抽出の1回目はツールを呼ばない応答にして、再試行の送信も確かめる。
    return models.length % 2 === 1 ? Response.json({ content: [] }) : toolResponse(validInput)
  }
  expect(DEFAULT_EXTRACTION_MODEL).toBe('claude-sonnet-5-6')
  expect(await extractWebhookEvents(env, post, fetcher)).toEqual(validInput)
  expect(models).toEqual(['claude-sonnet-5-6', 'claude-sonnet-5-6'])
  expect(await extractWebhookEvents(env, post, fetcher, 'claude-opus-5-6')).toEqual(validInput)
  expect(models.slice(2)).toEqual(['claude-opus-5-6', 'claude-opus-5-6'])
})

test('片方の設定だけ欠けても通信せず安全なコードを返す', async () => {
  const calls: string[] = []
  for (const config of [
    { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL },
    { ANTHROPIC_AUTH_TOKEN: env.ANTHROPIC_AUTH_TOKEN }
  ]) {
    await expect(
      extractWebhookEvents(config, post, async (url) => {
        calls.push(url)
        return toolResponse(validInput)
      })
    ).rejects.toThrow('extraction_not_configured')
  }
  expect(calls).toHaveLength(0)
})

test('autoのツール未呼び出しは1回だけ追加して回復する', async () => {
  const calls: string[] = []
  const extracted = await extractWebhookEvents(env, post, async (url, init) => {
    calls.push(url)
    expect(JSON.parse(String(init.body)).tool_choice).toEqual({ type: 'auto' })
    return calls.length === 1
      ? Response.json({ content: [{ type: 'text', text: 'Try again' }] })
      : toolResponse(validInput)
  })
  expect(calls).toHaveLength(2)
  expect(extracted).toEqual(validInput)
})

test('ツール未呼び出しが続いても2回で停止する', async () => {
  const calls: string[] = []
  await expect(
    extractWebhookEvents(env, post, async (url) => {
      calls.push(url)
      return Response.json({ content: [{ type: 'text', text: `${env.ANTHROPIC_AUTH_TOKEN} ${post.text}` }] })
    })
  ).rejects.toThrow('extraction_missing_tool_result')
  expect(calls).toHaveLength(2)
})

test('ツール未呼び出し後のHTTP失敗はさらに再試行しない', async () => {
  const calls: string[] = []
  await expect(
    extractWebhookEvents(env, post, async (url) => {
      calls.push(url)
      return calls.length === 1 ? Response.json({ content: [] }) : new Response('Unavailable', { status: 503 })
    })
  ).rejects.toThrow('extraction_http_503')
  expect(calls).toHaveLength(2)
})

test('未知の例外メッセージと偽装したエラーコードは公開しない', () => {
  // 旧: どちらも 'processing_failed' と完全一致。新: 接頭辞・段階（unknown）・例外名（Error）だけで、メッセージやコードは含めない。
  const fromMessage = webhookProcessingErrorCode(new Error(`${env.ANTHROPIC_AUTH_TOKEN} ${post.text}`))
  const fromForgedCode = webhookProcessingErrorCode({ code: env.ANTHROPIC_AUTH_TOKEN })
  expect(fromMessage).toBe('processing_failed:unknown:Error')
  expect(fromForgedCode).toBe('processing_failed:unknown:Error')
  for (const code of [fromMessage, fromForgedCode]) {
    expect(code).not.toContain(env.ANTHROPIC_AUTH_TOKEN)
    expect(code).not.toContain(post.text)
  }
})

test('local 以外では内部アドレス・https 以外の接続先へ送信しない', async () => {
  const calls: string[] = []
  for (const baseUrl of [
    'http://synthetic-model.example.test',
    'https://127.0.0.1',
    'https://169.254.169.254',
    'https://10.0.0.1',
    'https://[::1]',
    'not a url'
  ]) {
    for (const ENVIRONMENT of [undefined, 'prod']) {
      await expect(
        extractWebhookEvents({ ...env, ANTHROPIC_BASE_URL: baseUrl, ENVIRONMENT }, post, async (url) => {
          calls.push(url)
          return toolResponse(validInput)
        })
      ).rejects.toThrow('extraction_not_configured')
    }
  }
  expect(calls).toHaveLength(0)
})

test('local ではループバックの http を使える', async () => {
  const calls: string[] = []
  const local = { ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787', ENVIRONMENT: 'local' }
  await extractWebhookEvents(local, post, async (url) => {
    calls.push(url)
    return toolResponse(validInput)
  })
  expect(calls).toEqual(['http://127.0.0.1:8787/v1/messages'])
})

test('リダイレクトは追わず、3xx 応答の本文を破棄する', async () => {
  for (const status of [302, 307]) {
    const cancelled: boolean[] = []
    const redirects: unknown[] = []
    const body = new ReadableStream({
      cancel: () => {
        cancelled.push(true)
      }
    })
    await expect(
      extractWebhookEvents(env, post, async (_url, init) => {
        redirects.push(init.redirect)
        return new Response(body, { status, headers: { location: 'https://evil.example.test/' } })
      })
    ).rejects.toThrow(`extraction_http_${status}`)
    expect(redirects).toEqual(['manual'])
    expect(cancelled).toEqual([true])
  }
})
