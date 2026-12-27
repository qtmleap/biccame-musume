import { z } from 'zod'

/**
 * ページビュー統計のスキーマ
 */
export const PageViewStatsSchema = z.object({
  total: z.number().int().nonnegative(),
  today: z.number().int().nonnegative()
})

/**
 * ページビュー取得リクエストのクエリパラメータ
 */
export const PageViewQuerySchema = z.object({
  path: z.string().nonempty('パスは必須です').optional()
})

/** 記録するパスの上限（UTF-8 バイト数） */
const MAX_PATH_BYTES = 256

/**
 * ページビュー記録リクエストのスキーマ
 * パスは制御文字を含まない絶対パスに限り、クエリとハッシュを除いた長さで上限を判定する。
 */
export const TrackPageViewSchema = z.object({
  path: z
    .string()
    .nonempty('パスは必須です')
    .regex(/^\/\P{Cc}*$/u, 'パスは / で始まり、制御文字を含まない形式で指定してください')
    .transform((path) => path.replace(/[?#].*$/su, ''))
    .refine(
      (path) => new TextEncoder().encode(path).length <= MAX_PATH_BYTES,
      `パスは ${MAX_PATH_BYTES} バイト以内で指定してください`
    )
})

/**
 * ページビュー記録レスポンスのスキーマ
 */
export const TrackPageViewResponseSchema = z.object({
  success: z.boolean()
})
