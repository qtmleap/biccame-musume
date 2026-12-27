import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { DetectPostKindSchema } from '@biccame/shared/event-detect/post'
import { z } from 'zod'
import { GapCategorySchema, GapStatusSchema } from '../schema'
import { EMULATED_FILE, readJsonLines } from '../store'

// seed の入力: emulate の結果・posts.jsonl・characters.json の読み込み。

/** emulate の結果（EmulatedEvent）のうち、イベントを作るのに使う項目だけ。ほかの項目は読まない */
const SeedEventSchema = z.object({
  id: z.string().nonempty(),
  store: z.string().nonempty(),
  item: z.string().nonempty(),
  category: GapCategorySchema,
  startDate: z.string().nonempty().optional(),
  endDate: z.string().nonempty().optional(),
  endedAt: z.string().nonempty().optional(),
  quantity: z.number().int().positive().optional(),
  firstSeen: z.number(),
  /** 最後の言及の時刻（エポックミリ秒）。終了の情報が無いイベントの終了日の推定に使う */
  lastSeen: z.number(),
  /** 言及。古い順で、posts[0] が Clef の判定の対象（代表投稿） */
  posts: z.array(z.object({ postId: z.string().nonempty(), status: GapStatusSchema })).nonempty()
})

export type SeedEvent = z.infer<typeof SeedEventSchema>

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** emulate が書いた emulated-v1.json から、イベントを作るのに要る項目を読む。無い・形が合わないときは emulate のやり直しを促す */
export const readSeedEvents = async (dir: string): Promise<SeedEvent[]> => {
  const path = resolve(dir, EMULATED_FILE)
  if (!existsSync(path)) throw new Error(`${path}: not found (run emulate)`)
  const parsed = z.array(SeedEventSchema).safeParse(parseJson(await readFile(path, 'utf8')))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message} (re-run emulate)`)
  return parsed.data
}

const PostRecordSchema = z.object({
  id: z.string().nonempty(),
  screenName: z.string().nonempty(),
  // 投稿の種類。告知・開始の参考 URL はリプライ以外から選ぶ
  kind: DetectPostKindSchema,
  // 本文が無い（または文字列でない）レコードでも、アカウント名は使う。空の本文も許す（nonempty にするとレコードごと落ちる）
  text: z.string().min(0).optional()
})

export type PostRecord = z.infer<typeof PostRecordSchema>

/**
 * posts.jsonl（約 100 万件）から、指定した投稿 ID のアカウント名（screen_name）・投稿の種類（kind）・本文だけを集める。
 * 全件を保持せず 1 行ずつ読み、全部見つかった時点で止める。見つからなかった ID は返さない。
 */
export const readPostRecords = async (path: string, ids: ReadonlySet<string>) => {
  const found = new Map<string, PostRecord>()
  if (ids.size === 0) return found
  for await (const line of readJsonLines(path)) {
    const record = parseJson(line)
    if (typeof record !== 'object' || record === null || !('id' in record)) continue
    if (typeof record.id !== 'string' || !ids.has(record.id)) continue
    const parsed = PostRecordSchema.safeParse(record)
    if (parsed.success) found.set(parsed.data.id, parsed.data)
    if (found.size === ids.size) break
  }
  return found
}

/**
 * readPostRecords の結果を、同じ ID の集合（同じ Set）に対して 1 回だけ作る。アカウント名・種類・本文を別々に引いても、
 * 700MB の posts.jsonl を走査するのは 1 回で済む。
 */
export const sharedPostScan = (path: string) => {
  const scans = new WeakMap<ReadonlySet<string>, Promise<Map<string, PostRecord>>>()
  return (ids: ReadonlySet<string>) => {
    const known = scans.get(ids)
    if (known) return known
    const scan = readPostRecords(path, ids)
    scans.set(ids, scan)
    return scan
  }
}

/**
 * characters.json にはあるが、アプリの StoreKeySchema（packages/shared/src/schemas/store.dto.ts）に無い店舗キー。
 * アプリはイベントの stores を StoreKeySchema で読むので、このキーのイベントを作ると一覧の読み込みが壊れる恐れがある。
 * 一覧が実際の差と合っているかは、テストが store.dto.ts のソースと characters.json を突き合わせて確かめる。
 */
export const APP_UNSUPPORTED_STORES: readonly string[] = ['air']

// is_biccame_musume が無い要素は読み込みの時点でエラーにする（ビッカメ娘かどうかの判定を黙って省かない）
const CharactersSchema = z.array(
  z.object({ id: z.string().nonempty(), character: z.object({ is_biccame_musume: z.boolean() }) })
)

/**
 * characters.json の店舗キーと、そのうちビッカメ娘ではない店舗（character.is_biccame_musume が false。
 * air・biccamera・bicsim・naisen・oeraitan など）。店舗キーは直書きせず、characters.json の印から作る。
 */
export const readStoreMarks = async (path: string) => {
  const parsed = CharactersSchema.safeParse(parseJson(await readFile(path, 'utf8')))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message}`)
  return {
    storeKeys: new Set(parsed.data.map(({ id }) => id)),
    nonBiccameStores: new Set(parsed.data.filter(({ character }) => !character.is_biccame_musume).map(({ id }) => id))
  }
}
