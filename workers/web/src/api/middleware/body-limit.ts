import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'

/**
 * 本文を実際に読みながら UTF-8 バイト数を数え、上限を超えた時点で読み取りを中断して null を返す。
 */
const readBody = async (
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array<ArrayBuffer> | null> => {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  const state = { size: 0 }
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) {
        const body = new Uint8Array(state.size)
        chunks.reduce((offset, value) => {
          body.set(value, offset)
          return offset + value.byteLength
        }, 0)
        return body
      }
      state.size += chunk.value.byteLength
      if (state.size > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * リクエスト本文の上限を実測の UTF-8 バイト数で検査する Middleware。超過時は 413 を返す。
 *
 * Hono 標準の `bodyLimit` は Content-Length があるとその申告値だけで判定するため使わない。
 * 読み取った本文は同じ内容の Request に差し替え、後続の JSON 検証がそのまま読めるようにする。
 */
export const limitBody = (maxBytes: number) =>
  createMiddleware(async (c, next) => {
    const stream = c.req.raw.body
    if (stream !== null) {
      const body = await readBody(stream, maxBytes)
      if (body === null) {
        throw new HTTPException(413, { message: `リクエスト本文は${maxBytes}バイト以内にしてください。` })
      }
      c.req.raw = new Request(c.req.raw, { body })
    }
    await next()
  })
