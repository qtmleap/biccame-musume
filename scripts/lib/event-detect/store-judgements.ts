import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { ExtractionConditionsSchema } from '@biccame/shared/event-detect/extraction'
import { z } from 'zod'
import { QUESTION_VERSION } from './decide'
import { EXTRACT_VERSION } from './extract'
import { JUDGE_MODEL } from './judge'
import { EmulatedIdSchema, EmulatedVerifySchema, GapCategorySchema, GapStatusSchema } from './schema'
import { parseLine, readJson } from './store-io'

// emulate の結果と、LLM・Clef の判定キャッシュの読み込み。型の循環を避けるため analysis.ts・api.ts は import しない。

/**
 * emulate コマンドが書く結果のファイル名。emulate.ts の LINK_VERSION から作る名前と一致させる（テストで確かめる）。
 * emulate-link.ts は judge.ts を通して store.ts を import しているので、循環を避けて LINK_VERSION は読まずに文字列で持つ。
 */
export const EMULATED_FILE = 'emulated-v2.json'

const EmulatedDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/**
 * emulate の結果（EmulatedEvent）のうち、統計と LLM イベントの画面に使う項目。ほかの項目は読まない。
 * emulate-link.ts は judge.ts を通して store.ts を import しているので、循環を避けて型はここで Zod から作る。
 * 言及の再確認（verify）は、画面に出す choice・probability・merged だけを読む。
 */
const EmulatedEventSchema = z.object({
  conditions: ExtractionConditionsSchema.default([]),
  id: EmulatedIdSchema,
  store: z.string().nonempty(),
  item: z.string().nonempty(),
  category: GapCategorySchema,
  status: GapStatusSchema,
  startDate: EmulatedDaySchema.optional(),
  endDate: EmulatedDaySchema.optional(),
  quantity: z.number().int().positive().optional(),
  endedAt: EmulatedDaySchema.optional(),
  startUnknown: z.boolean(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  posts: z.array(
    z.object({
      postId: z.string().nonempty(),
      status: GapStatusSchema,
      index: z.number().int().nonnegative(),
      verify: EmulatedVerifySchema.optional()
    })
  )
})

export type EmulatedRecord = z.infer<typeof EmulatedEventSchema>

const EmulatedEventsSchema = z.array(EmulatedEventSchema)

/**
 * emulate コマンドが書く、作ったイベントの一覧。コマンドを実行していなければ undefined。
 * emulatedAt はファイルの更新時刻で、いつのエミュレート結果かを表す。
 */
export const readEmulatedEvents = async (
  dir: string
): Promise<{ events: readonly EmulatedRecord[]; emulatedAt: string } | undefined> => {
  const path = resolve(dir, EMULATED_FILE)
  if (!existsSync(path)) return undefined
  // 更新時刻は中身より先に取る。読む間に書き換わっても、時刻が中身より新しくなることはない
  const info = await stat(path)
  const parsed = EmulatedEventsSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message} (re-run emulate)`)
  return { events: parsed.data, emulatedAt: info.mtime.toISOString() }
}

/** 判定キャッシュを 1 回に読むファイル数。3 万を超えるので、同時に開く数を絞る */
const JUDGEMENT_READ_CONCURRENCY = 64

/** 確率は 0〜1。整数の 0・1 もある */
const ProbabilitySchema = z.number().min(0).max(1)

/** judge コマンド（質問 v1）のキャッシュ。必要な項目だけ読む */
const JudgeCacheSchema = z.object({
  postId: z.string().nonempty(),
  answers: z.object({ is_event: ProbabilitySchema })
})

/** extract コマンド（質問 v2）のキャッシュ */
const ExtractCacheSchema = z.object({ postId: z.string().nonempty(), isEvent: ProbabilitySchema })

/** eval が残す Clef の判定。is_event は「はい」の確率（noul） */
const ClefCacheSchema = z.object({
  postId: z.string().nonempty(),
  model: ClefModelSchema,
  response: z.object({
    answers: z.object({ is_event: z.object({ type: z.literal('noul'), noul: ProbabilitySchema }) })
  })
})

/**
 * キャッシュのディレクトリの *.json を並列度を絞って 1 件ずつ読み、parse が値を返したものを返す。
 * 並びはファイル名の昇順で、読み終えた順に依らない。読めない・JSON でない・形が合わないファイルは invalid に数える。
 * 書き込み中の *.tmp は対象にしない。ディレクトリが無ければ空。
 */
const readCacheDir = async <T>(dir: string, parse: (raw: unknown) => T | undefined) => {
  const names = existsSync(dir) ? (await readdir(dir)).filter((name) => name.endsWith('.json')).sort() : []
  const results: (T | undefined)[] = names.map(() => undefined)
  const queue = { next: 0 }
  const worker = async () => {
    for (;;) {
      const index = queue.next
      queue.next += 1
      if (index >= names.length) return
      results[index] = parse(await readFile(resolve(dir, names[index]), 'utf8').then(parseLine, () => undefined))
    }
  }
  await Promise.all(Array.from({ length: JUDGEMENT_READ_CONCURRENCY }, worker))
  const entries = results.flatMap((result) => (result === undefined ? [] : [result]))
  return { entries, invalid: names.length - entries.length }
}

/** 投稿 ID → 確率の Map に入れる。同じ投稿があれば後のもので上書きする */
const fillProbabilities = (
  target: Map<string, number>,
  entries: readonly { postId: string; probability: number }[]
) => {
  for (const entry of entries) target.set(entry.postId, entry.probability)
}

/**
 * 判定のキャッシュ（judge・extract・eval が残す JSON）から、投稿 ID → イベントである確率を読む。
 * llm は extract（質問 v2）を優先し、それが無い投稿だけ judge（質問 v1）を使う。clef は同じ投稿に clef と
 * clef-flash の両方があれば clef を使う。同じ投稿が同じ種類に複数あれば、ファイル名の昇順で後のものが残る。
 * invalid は形が合わず飛ばしたファイルの数。ディレクトリが無ければ、その種類は空の Map。
 */
export const readJudgements = async (dir: string) => {
  const judge = await readCacheDir(resolve(dir, 'judge', JUDGE_MODEL, QUESTION_VERSION), (raw) => {
    const parsed = JudgeCacheSchema.safeParse(raw)
    return parsed.success ? { postId: parsed.data.postId, probability: parsed.data.answers.is_event } : undefined
  })
  const extract = await readCacheDir(resolve(dir, 'extract', JUDGE_MODEL, EXTRACT_VERSION), (raw) => {
    const parsed = ExtractCacheSchema.safeParse(raw)
    return parsed.success ? { postId: parsed.data.postId, probability: parsed.data.isEvent } : undefined
  })
  const clef = await readCacheDir(resolve(dir, 'clef', QUESTION_VERSION), (raw) => {
    const parsed = ClefCacheSchema.safeParse(raw)
    return parsed.success
      ? {
          postId: parsed.data.postId,
          model: parsed.data.model,
          probability: parsed.data.response.answers.is_event.noul
        }
      : undefined
  })
  // 優先度の低い方から入れ、優先する方で上書きする
  const llm = new Map<string, number>()
  fillProbabilities(llm, judge.entries)
  fillProbabilities(llm, extract.entries)
  const clefs = new Map<string, number>()
  fillProbabilities(
    clefs,
    clef.entries.filter((entry) => entry.model === 'clef-flash')
  )
  fillProbabilities(
    clefs,
    clef.entries.filter((entry) => entry.model === 'clef')
  )
  return { llm, clef: clefs, invalid: judge.invalid + extract.invalid + clef.invalid }
}
