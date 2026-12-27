import { existsSync } from 'node:fs'
import { ExtractionConditionsSchema } from '@biccame/shared/event-detect/extraction'
import { z } from 'zod'
import type { StoreAccount } from './analysis-core'
import type { GapEventsFile } from './gap-events'
import { type GoldEvent, GoldEventSchema } from './gold'
import { GapStatusSchema, GapVerifySchema, LabelSchema, type Labels } from './schema'
import { readJson, writeAtomic } from './store-io'

// 正解データ・店舗（characters.json）・手動ラベル・登録漏れ候補の読み書き。

const GoldFileSchema = z.object({ fetchedAt: z.iso.datetime(), source: z.url(), events: z.array(GoldEventSchema) })

export const writeGold = (path: string, source: string, events: readonly GoldEvent[], fetchedAt: string) =>
  writeAtomic(path, `${JSON.stringify({ fetchedAt, source, events }, null, 2)}\n`)

export const readGold = async (path: string) => {
  const parsed = GoldFileSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return parsed.data
}

const CharactersSchema = z.array(
  z.object({
    id: z.string().nonempty(),
    character: z.object({ name: z.string().nonempty(), twitter_id: z.string().nonempty().optional() })
  })
)

/**
 * characters.json の店舗アカウント。bot 通知用の固定 40 店舗ではなく、X アカウントを持つ全店舗。
 */
export const readStoreAccounts = async (path: string): Promise<StoreAccount[]> => {
  const parsed = CharactersSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return parsed.data.flatMap(({ id, character }) =>
    character.twitter_id ? [{ storeId: id, name: character.name, screenName: character.twitter_id }] : []
  )
}

const StoreNamesSchema = z.array(
  z.object({
    id: z.string().nonempty(),
    character: z.object({ name: z.string().nonempty() }),
    store: z.object({ name: z.string().nonempty().nullable().optional() }).nullable().optional()
  })
)

/**
 * 店舗キー → 本文に出てくる呼び名（キャラ名・店舗名）。店舗の候補を本文から拾うのに使う。
 */
export const readStoreNames = async (path: string): Promise<Map<string, string[]>> => {
  const parsed = StoreNamesSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return new Map(
    parsed.data.map(({ id, character, store }) => [
      id,
      [character.name, ...(store?.name ? [store.name.replace(/^ビックカメラ\s*/, '')] : [])]
    ])
  )
}

const StoreBirthdaysSchema = z.array(
  z.object({
    character: z.object({ twitter_id: z.string().nonempty().optional(), birthday: z.iso.date().optional() })
  })
)

/**
 * 店舗アカウント（小文字の twitter_id）→ 擬人化記念日の JST 0 時（epoch ミリ秒）。
 * 誕生日かアカウントの無いキャラクターは含めない。
 */
export const readStoreBirthdays = async (path: string): Promise<Map<string, number>> => {
  const parsed = StoreBirthdaysSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return new Map(
    parsed.data.flatMap(({ character }): [string, number][] =>
      character.twitter_id && character.birthday
        ? // 記念日は日本時間の暦日。実行環境のタイムゾーンに依らないよう +09:00 を明示して読む
          [[character.twitter_id.toLowerCase(), Date.parse(`${character.birthday}T00:00:00+09:00`)]]
        : []
    )
  )
}

/** キャラクター名（救済語に使う）。characters.json の全キャラクター */
export const readCharacterNames = async (path: string): Promise<string[]> =>
  [...(await readStoreNames(path)).values()].map((names) => names[0])

const LabelsFileSchema = z.record(z.string().regex(/^\d+$/), LabelSchema)

export const readLabels = async (path: string): Promise<Labels> => {
  if (!existsSync(path)) return {}
  const parsed = LabelsFileSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return parsed.data
}

export const writeLabels = (path: string, labels: Labels) => writeAtomic(path, `${JSON.stringify(labels, null, 2)}\n`)

const GapEventsFileSchema = z.object({
  generatedAt: z.iso.datetime(),
  verify: z.object({ model: z.string().nonempty(), threshold: z.number() }).nullable(),
  processed: z.array(z.string().nonempty()),
  events: z.array(
    z.object({
      id: z.string().nonempty(),
      store: z.string().nonempty(),
      item: z.string().nonempty(),
      // 抽出はアクスタも独立した配布物として保持する。
      category: z.enum(['limited_card', 'regular_card', 'ackey', 'acsta', 'other']),
      conditions: ExtractionConditionsSchema.default([]),
      status: GapStatusSchema,
      startDate: z.string().nonempty().optional(),
      endDate: z.string().nonempty().optional(),
      quantity: z.number().int().positive().optional(),
      endedAt: z.string().nonempty().optional(),
      startUnknown: z.boolean(),
      firstSeen: z.number(),
      lastSeen: z.number(),
      posts: z.array(
        z.object({
          postId: z.string().nonempty(),
          status: GapStatusSchema,
          index: z.number().int().nonnegative(),
          verify: GapVerifySchema.optional()
        })
      )
    })
  )
}) satisfies z.ZodType<GapEventsFile>

/** gaps コマンドが書く登録漏れ候補のイベント。コマンドを実行していなければ undefined */
export const readGapEvents = async (path: string): Promise<GapEventsFile | undefined> => {
  if (!existsSync(path)) return undefined
  const parsed = GapEventsFileSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message} (re-run gaps)`)
  return parsed.data
}
