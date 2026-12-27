import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { type DetectPost, DetectPostSchema } from '@biccame/shared/event-detect/post'
import { z } from 'zod'
import { parseArchivePage } from '../post-archive'
import { fromArchiveRecord } from './raw'

// .cache/event-detect/ のファイルの読み書きと、投稿アーカイブの変換。どれもローカルのファイルで、外部には書かない。

/** JSON ファイルを読む。形の検査は呼び出し側で行う（store-*.ts の内部用） */
export const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))

export const writeAtomic = async (path: string, body: string) => {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tmp, body)
  await rename(tmp, path)
}

/**
 * JSONL を 1 行ずつ返す。node:readline は本文中の U+2028 や単独の CR でも行を分けるため使わない。
 */
export async function* readJsonLines(path: string): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  const state = { rest: '' }
  for await (const chunk of createReadStream(path)) {
    const lines = (state.rest + decoder.decode(chunk, { stream: true })).split('\n')
    // split は必ず 1 要素以上返す。末尾は次のチャンクと繋がる途中の行。
    state.rest = lines[lines.length - 1]
    yield* lines.slice(0, -1)
  }
  const last = state.rest + decoder.decode()
  if (last) yield last
}

/** 変換した件数。skipped は飛ばした理由ごとの件数 */
type Conversion = { lines: number; posts: number; skipped: Record<string, number> }

/**
 * アーカイブのレコードを 1 件ずつ変換し、投稿 ID で重複を除いて書き出す。birthdays（小文字のアカウント →
 * 記念日の JST 0 時）を渡すと、記念日より前の投稿は除く（before_birthday）。Map に無いアカウントは除かない。
 * 重複の判定を先にするので、記念日前の投稿は一度だけ before_birthday に数え、2 回目以降は duplicate になる。
 * よって posts + before_birthday は、重複を除いた変換できた投稿の数と一致する。
 */
const convertRecords = async (
  records: AsyncIterable<unknown>,
  outPath: string,
  onProgress?: (lines: number) => void,
  birthdays?: ReadonlyMap<string, number>
): Promise<Conversion> => {
  const seen = new Set<string>()
  const output: string[] = []
  const skipped: Record<string, number> = {}
  const state = { lines: 0 }
  for await (const record of records) {
    state.lines += 1
    if (onProgress && state.lines % 10_000 === 0) onProgress(state.lines)
    const result = fromArchiveRecord(record)
    if ('skipped' in result) {
      increment(skipped, result.skipped)
      continue
    }
    if (seen.has(result.post.id)) {
      increment(skipped, 'duplicate')
      continue
    }
    seen.add(result.post.id)
    const birthday = birthdays?.get(result.post.screenName.toLowerCase())
    if (birthday !== undefined && Date.parse(result.post.createdAt) < birthday) {
      increment(skipped, 'before_birthday')
      continue
    }
    output.push(JSON.stringify(result.post))
  }
  await writeAtomic(outPath, `${output.join('\n')}\n`)
  return { lines: state.lines, posts: output.length, skipped }
}

async function* archiveLines(archivePath: string): AsyncGenerator<unknown> {
  for await (const line of readJsonLines(archivePath)) if (line.trim()) yield parseLine(line)
}

/**
 * アーカイブの JSONL を 1 行ずつ変換する。1GB 近くあるので全体を読み込まない。
 */
export const convertArchive = (
  archivePath: string,
  outPath: string,
  onProgress?: (lines: number) => void,
  birthdays?: ReadonlyMap<string, number>
) => convertRecords(archiveLines(archivePath), outPath, onProgress, birthdays)

/**
 * ページの番号順に並べたファイル名（000001.json …）。
 */
const pageNames = async (pagesDir: string) =>
  (await readdir(pagesDir)).filter((name) => /^\d{6}\.json$/.test(name)).sort()

async function* pageRecords(pagesDir: string, onPageError: (name: string) => void): AsyncGenerator<unknown> {
  for (const name of await pageNames(pagesDir)) {
    const envelope = await readFile(resolve(pagesDir, name), 'utf8').then(parseLine, () => undefined)
    const response = PageEnvelopeSchema.safeParse(envelope)
    if (!response.success) {
      onPageError(name)
      continue
    }
    // 取得スクリプトと同じパーサで投稿に戻す。失敗したページ（エラー応答など）は数えて飛ばす
    const parsed = (() => {
      try {
        return parseArchivePage(response.data.response, 'list')
      } catch {
        return undefined
      }
    })()
    if (!parsed) {
      onPageError(name)
      continue
    }
    for (const post of parsed.posts) yield post
  }
}

const PageEnvelopeSchema = z.object({ version: z.literal(2), response: z.unknown() })

/**
 * list-timeline アーカイブのページ（pages/*.json）から直接変換する。posts.jsonl は取得の最後にしか
 * 書き直されないので、取得中のアーカイブはページの方が新しい。読むだけで取得中のジョブには触れない。
 */
export const convertArchivePages = async (
  pagesDir: string,
  outPath: string,
  onProgress?: (lines: number) => void,
  birthdays?: ReadonlyMap<string, number>
): Promise<Conversion & { pages: number; badPages: number }> => {
  const bad: string[] = []
  const pages = (await pageNames(pagesDir)).length
  const result = await convertRecords(
    pageRecords(pagesDir, (name) => bad.push(name)),
    outPath,
    onProgress,
    birthdays
  )
  return { ...result, pages, badPages: bad.length }
}

const increment = (counts: Record<string, number>, key: string) => {
  counts[key] = key in counts ? counts[key] + 1 : 1
}

/** JSON の 1 件を読む。JSON でなければ undefined（store-*.ts の内部用） */
export const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

export const readPosts = async (path: string): Promise<DetectPost[]> => {
  const posts: DetectPost[] = []
  for await (const line of readJsonLines(path)) {
    if (!line.trim()) continue
    const parsed = DetectPostSchema.safeParse(parseLine(line))
    if (!parsed.success) throw new Error(`${path}:${posts.length + 1}: ${parsed.error.message}`)
    posts.push(parsed.data)
  }
  return posts
}

/**
 * prepare が書く変換元の情報。アーカイブの取得が終わっていない（complete=false）場合、
 * 期間内でも投稿が欠けていることがある。
 */
export const MetaSchema = z.object({
  archive: z.string().nonempty(),
  from: z.iso.datetime(),
  until: z.iso.datetime(),
  complete: z.boolean(),
  coverageVerified: z.boolean(),
  pages: z.number().int().nonnegative(),
  posts: z.number().int().nonnegative()
})

export type Meta = z.infer<typeof MetaSchema>

export const readMeta = async (path: string): Promise<Meta> => {
  const parsed = MetaSchema.safeParse(await readJson(path))
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.message} (re-run prepare)`)
  return parsed.data
}

const ArchiveScopeSchema = z.object({ from: z.iso.datetime(), until: z.iso.datetime() })

const ArchiveManifestSchema = z.object({
  complete: z.boolean(),
  coverageVerified: z.boolean(),
  pages: z.number().int().nonnegative(),
  posts: z.number().int().nonnegative(),
  /** 全履歴（all_history）の取得では from が null で、期間の下限が無い */
  effectiveScope: z.object({ from: z.iso.datetime().nullable() }).optional(),
  /** 取得した投稿の最古の日時 */
  minTimestamp: z.iso.datetime().optional()
})

/**
 * list-timeline アーカイブの scope.json と manifest.json から期間と取得状況を読む。全履歴の取得では
 * scope.json の from は実データの下限ではないので、manifest の minTimestamp を下限にする。
 */
export const readArchiveState = async (archivePath: string) => {
  const scope = ArchiveScopeSchema.safeParse(await readJson(resolve(archivePath, '../scope.json')))
  if (!scope.success) throw new Error(`scope.json: ${scope.error.message}`)
  const manifest = ArchiveManifestSchema.safeParse(await readJson(resolve(archivePath, '../manifest.json')))
  if (!manifest.success) throw new Error(`manifest.json: ${manifest.error.message}`)
  const { effectiveScope, minTimestamp } = manifest.data
  const from = effectiveScope?.from === null && minTimestamp !== undefined ? minTimestamp : scope.data.from
  return {
    from,
    until: scope.data.until,
    complete: manifest.data.complete,
    coverageVerified: manifest.data.coverageVerified,
    pages: manifest.data.pages,
    archivePosts: manifest.data.posts
  }
}
