import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { dayjs } from '../timeline/utils/dayjs'
import type { PostRow } from './analysis'
import type { ExtractedCategory, ExtractedEvent, ExtractedStatus } from './extract'
import { type CallStats, callTool, JUDGE_MODEL, type JudgeEndpoint } from './judge'
import { writeAtomic } from './store-io'

// エミュレートで、言及 1 件がどのイベントの話かを決めて、イベントに取り込む。

export const LINK_VERSION = 'v2'

const DAY = 86_400_000
/** 最後の言及からこれ以上経ったイベントは候補にしない（終了日の無い配布は数か月続くことがある） */
const STALE_AFTER = 120 * DAY
/** 終了したイベントも、繰り返しの終了報告を受けられるよう少しの間は候補に残す */
const ENDED_GRACE = 3 * DAY
const MAX_CANDIDATES = 30

const STATUS_RANK: Record<ExtractedStatus, number> = { announce: 0, start: 1, ongoing: 1, end: 2 }

export type Mention = {
  store: string
  row: PostRow
  index: number
  event: ExtractedEvent
  state: string
}

/**
 * 再確認（Verifier）の結果。choice と probabilities のキーは、その時点の候補のイベント ID か 'new'。
 * Verifier が返す e0 などの番号はイベントが増えると指す先が変わるので、保存するときに ID へ直す。
 */
export type VerifyRecord = {
  choice: string
  /** 選ばれた選択肢の確率 */
  probability: number
  probabilities: Record<string, number>
  /** 実際に既存のイベントへ合流させたか。しきい値に届かなかった・new と答えた場合は false */
  merged: boolean
}

export type EmulatedEvent = {
  id: string
  store: string
  item: string
  category: ExtractedCategory
  conditions: ExtractedEvent['conditions']
  status: ExtractedStatus
  startDate?: string
  endDate?: string
  quantity?: number
  /** 終了報告の投稿日（YYYY-MM-DD） */
  endedAt?: string
  /** 終了報告から作られ、開始の投稿を見ていない */
  startUnknown: boolean
  firstSeen: number
  lastSeen: number
  /** verify は再確認をした言及だけに付く。再確認が無い・失敗した言及には付かない */
  posts: { postId: string; status: ExtractedStatus; index: number; verify?: VerifyRecord }[]
}

export type LinkDecision = {
  key: string
  choice: string
  usage: { input_tokens: number; output_tokens: number }
}

const jstDate = (time: number) => dayjs(time).format('YYYY-MM-DD')

/**
 * 「新規」と判断された言及を別のモデルで確かめる。候補のうち同じイベントはどれか（なければ new）を
 * 選ばせ、選んだ候補の番号（e0 など）とその確率を返す。確率が threshold 以上のときだけ合流させる。
 * probabilities は選択肢ごとの確率で、キーは choice と同じく e0 などの番号か new。
 */
export type Verifier = (
  mention: Mention,
  candidates: readonly EmulatedEvent[]
) => Promise<{ choice: string; probability: number; probabilities: Record<string, number>; cached: boolean }>

export const candidatesAt = (events: readonly EmulatedEvent[], time: number) =>
  events
    .filter((event) => time - event.lastSeen <= STALE_AFTER)
    .filter((event) => event.endedAt === undefined || time - event.lastSeen <= ENDED_GRACE)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, MAX_CANDIDATES)

export const describeEvent = (event: EmulatedEvent) =>
  [
    `${event.item}（${event.category}、状態 ${event.status}）`,
    `開始 ${event.startDate ? event.startDate : event.startUnknown ? '不明' : '未定'}`,
    `終了予定 ${event.endDate ? event.endDate : '未定'}`,
    event.quantity ? `配布数 ${event.quantity}` : undefined,
    `配布条件 ${JSON.stringify(event.conditions)}`,
    `最初の言及 ${jstDate(event.firstSeen)}、最後の言及 ${jstDate(event.lastSeen)}、言及 ${event.posts.length} 件`
  ]
    .filter((part) => part !== undefined)
    .join(' / ')

export const describeMention = (mention: Mention) => {
  const event = mention.event
  return [
    `配布物: ${event.item}（${event.category}）`,
    `状態: ${event.status}`,
    `配布条件: ${JSON.stringify(event.conditions)}`,
    `開始日: ${event.startDate ? event.startDate : '本文に無い'}`,
    `終了日: ${event.endDate ? event.endDate : '本文に無い'}`,
    event.quantity ? `配布数: ${event.quantity}` : undefined
  ]
    .filter((part) => part !== undefined)
    .join(' / ')
}

const SYSTEM = [
  'あなたはビッカメ娘（ビックカメラの店舗擬人化キャラクター）のノベルティ配布イベントの一覧を管理しています。',
  '店舗ごとに、X の投稿を古い順に読んでイベント一覧を更新しています。',
  '投稿と、その投稿から読み取った配布イベント 1 件、この店舗で進行中のイベントの一覧が与えられます。',
  '読み取ったイベントが一覧のどれと同じイベントか、answer ツールの choice で答えてください。',
  '- 一覧の同じイベント（同じ配布物の告知の繰り返し、開始・継続・終了の報告）なら、そのキー（e0 など）',
  '- 一覧に無い新しい配布イベントなら new',
  '- この店舗の配布イベントではない、または判断できないなら none',
  '配布物の名前の表記は投稿ごとに揺れます。同じ配布物・開催日・配布条件の案内だけを同じイベントとみなしてください。',
  '同じカテゴリや同じ日付でも、異なる配布物や異なる購入条件なら別のイベントです。同一投稿の別の配布物を合流させないでください。',
  '一方、時期の違う同じ種類の配布物（毎年のハロウィン名刺、月替わりの名刺など）は別のイベントです。'
].join('\n')

export const linkKey = (store: string, mention: Mention, candidates: readonly EmulatedEvent[]) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        model: JUDGE_MODEL,
        version: LINK_VERSION,
        store,
        post: mention.row.post.id,
        index: mention.index,
        event: mention.event,
        candidates: candidates.map(describeEvent)
      })
    )
    .digest('hex')
    .slice(0, 32)

export const decideLink = async (
  endpoint: JudgeEndpoint,
  cacheDir: string,
  mention: Mention,
  candidates: readonly EmulatedEvent[],
  stats: CallStats
): Promise<{ choice: string; cached: boolean; usage: LinkDecision['usage'] }> => {
  const keys = candidates.map((_, index) => `e${index}`)
  const key = linkKey(mention.store, mention, candidates)
  const path = resolve(cacheDir, `${key}.json`)
  if (existsSync(path)) {
    const decision: LinkDecision = JSON.parse(await readFile(path, 'utf8'))
    return { choice: decision.choice, cached: true, usage: decision.usage }
  }
  const options = [...keys, 'new', 'none']
  const result = await callTool(
    endpoint,
    {
      system: SYSTEM,
      user: [
        mention.state,
        '',
        `この投稿から読み取った配布イベント: ${describeMention(mention)}`,
        '',
        `店舗 ${mention.store} で進行中のイベント:`,
        ...candidates.map((event, index) => `e${index}: ${describeEvent(event)}`)
      ].join('\n'),
      schema: {
        type: 'object',
        properties: { choice: { type: 'string', enum: options } },
        required: ['choice'],
        additionalProperties: false
      },
      validate: (input) => {
        const choice = typeof input === 'object' && input !== null ? Reflect.get(input, 'choice') : undefined
        return typeof choice === 'string' && options.includes(choice)
          ? { ok: true, value: choice }
          : { ok: false, reason: `bad choice ${String(choice)}` }
      }
    },
    stats
  )
  const decision: LinkDecision = { key, choice: result.value, usage: result.usage }
  await writeAtomic(path, JSON.stringify(decision))
  return { choice: result.value, cached: false, usage: result.usage }
}

/** 言及をイベントに取り込む */
export const applyMention = (event: EmulatedEvent, mention: Mention, verify?: VerifyRecord) => {
  const time = mention.row.time
  const status = mention.event.status
  if (STATUS_RANK[status] >= STATUS_RANK[event.status]) event.status = status
  if (!event.startDate && mention.event.startDate) event.startDate = mention.event.startDate
  if (!event.startDate && (status === 'start' || status === 'ongoing') && !event.startUnknown)
    event.startDate = jstDate(time)
  if (event.conditions.length === 0 && mention.event.conditions.length > 0) event.conditions = mention.event.conditions
  if (mention.event.endDate) event.endDate = mention.event.endDate
  if (!event.quantity && mention.event.quantity) event.quantity = mention.event.quantity
  if (status === 'end' && !event.endedAt) event.endedAt = jstDate(time)
  event.lastSeen = Math.max(event.lastSeen, time)
  event.posts.push({ postId: mention.row.post.id, status, index: mention.index, ...(verify ? { verify } : {}) })
}

/** 言及から新しいイベントを作る */
export const createEmulatedEvent = (mention: Mention, sequence: number, verify?: VerifyRecord): EmulatedEvent => {
  const status = mention.event.status
  const event: EmulatedEvent = {
    id: `${mention.store}-${sequence}`,
    store: mention.store,
    item: mention.event.item,
    category: mention.event.category,
    conditions: mention.event.conditions,
    status,
    startUnknown: status === 'end',
    firstSeen: mention.row.time,
    lastSeen: mention.row.time,
    posts: []
  }
  applyMention(event, mention, verify)
  return event
}

/** Verifier が返す選択肢のキー（e0 など）を、その時点の候補のイベント ID にする。new と範囲外はそのまま */
const idOfKey = (key: string, candidates: readonly EmulatedEvent[]) => {
  const candidate = key === 'new' ? undefined : candidates[Number(key.slice(1))]
  return candidate ? candidate.id : key
}

/**
 * 再確認が既存のイベントを選んでいればそのイベント（target）と、確率の記録（record）。
 * 確認に失敗したら Haiku の判断（新規）のままで、記録も無い。
 */
export const verifyNew = async (
  verify: { check: Verifier; threshold: number },
  mention: Mention,
  candidates: readonly EmulatedEvent[],
  progress: { verified: number; verifyFailed: number }
): Promise<{ target: EmulatedEvent | undefined; record: VerifyRecord | undefined }> => {
  progress.verified += 1
  const result = await verify.check(mention, candidates).catch(() => undefined)
  if (!result) {
    progress.verifyFailed += 1
    return { target: undefined, record: undefined }
  }
  const target =
    result.choice !== 'new' && result.probability >= verify.threshold
      ? candidates[Number(result.choice.slice(1))]
      : undefined
  return {
    target,
    record: {
      choice: idOfKey(result.choice, candidates),
      probability: result.probability,
      probabilities: Object.fromEntries(
        Object.entries(result.probabilities).map(([key, value]) => [idOfKey(key, candidates), value])
      ),
      merged: target !== undefined
    }
  }
}
