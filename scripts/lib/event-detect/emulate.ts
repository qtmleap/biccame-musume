import { mkdir } from 'node:fs/promises'
import type { PostRow, StoreAccount } from './analysis'
import {
  applyMention,
  candidatesAt,
  createEmulatedEvent,
  decideLink,
  type EmulatedEvent,
  type Mention,
  type Verifier,
  verifyNew
} from './emulate-link'
import type { Extraction } from './extract'
import { type CallStats, emptyStats, type JudgeEndpoint } from './judge'

// イベント作成のエミュレート。抽出（extract.ts）で配布イベントの言及と判定された投稿を、店舗ごとに
// 古い順に読み、その時点で手元にあるイベント一覧のどれの話か（または新しいイベントか）を Haiku に選ばせる。
// D1 のイベントは店舗ごとに 1 件なので、エミュレートも店舗ごとに行う。コラボ告知のように 1 投稿が
// 複数店舗に言及していれば、それぞれの店舗の流れに入る。
// 店舗の流れは前の判断に依存するので順番に処理し、店舗どうしは並列に流す。
// 言及 1 件ごとの照合は emulate-link.ts にある。

export {
  describeEvent,
  describeMention,
  type EmulatedEvent,
  LINK_VERSION,
  type LinkDecision,
  linkKey,
  type Mention,
  type Verifier,
  type VerifyRecord
} from './emulate-link'

/**
 * 抽出結果を店舗ごとの言及の列にする。isEvent がしきい値未満の投稿は使わない。
 * 店舗の候補が空のイベントは投稿者の店舗に入れる。
 */
export const buildTimelines = (
  items: readonly { row: PostRow; extraction: Extraction; state: string }[],
  accounts: readonly StoreAccount[],
  threshold = 0.5
): Map<string, Mention[]> => {
  const timelines = new Map<string, Mention[]>()
  for (const { row, extraction, state } of items) {
    if (
      extraction.isEvent < threshold ||
      (extraction.itemCountAudit !== undefined && extraction.itemCountAudit.status !== 'matched')
    )
      continue
    const own = accounts
      .filter((account) => account.screenName.toLowerCase() === row.post.screenName.toLowerCase())
      .map((account) => account.storeId)
    for (const [index, event] of extraction.events.entries()) {
      const stores = event.stores.length > 0 ? event.stores : own
      for (const store of new Set(stores)) {
        const mention: Mention = { store, row, index, event, state }
        const list = timelines.get(store)
        if (list) list.push(mention)
        else timelines.set(store, [mention])
      }
    }
  }
  for (const list of timelines.values()) list.sort((a, b) => a.row.time - b.row.time || a.index - b.index)
  return timelines
}

export type EmulateProgress = {
  stores: number
  storesDone: number
  mentions: number
  mentionsDone: number
  calls: number
  cachedCalls: number
  created: number
  linked: number
  ignored: number
  failed: number
  /** 再確認（verify）に回した言及と、そこで既存のイベントに合流させた言及 */
  verified: number
  merged: number
  verifyFailed: number
  stats: CallStats
  inputTokens: number
  outputTokens: number
}

/**
 * 店舗ごとにエミュレートする。判断の失敗（API が返らない）はその言及を飛ばして続ける。
 */
export const runEmulation = async (options: {
  timelines: Map<string, Mention[]>
  endpoint: JudgeEndpoint
  cacheDir: string
  concurrency: number
  verify?: { check: Verifier; threshold: number }
  onProgress?: (progress: EmulateProgress) => void
  onError?: (mention: Mention, error: unknown) => void
}): Promise<{ events: EmulatedEvent[]; progress: EmulateProgress }> => {
  await mkdir(options.cacheDir, { recursive: true })
  const stores = [...options.timelines.keys()].sort()
  const progress: EmulateProgress = {
    stores: stores.length,
    storesDone: 0,
    mentions: [...options.timelines.values()].reduce((sum, list) => sum + list.length, 0),
    mentionsDone: 0,
    calls: 0,
    cachedCalls: 0,
    created: 0,
    linked: 0,
    ignored: 0,
    failed: 0,
    verified: 0,
    merged: 0,
    verifyFailed: 0,
    stats: emptyStats(),
    inputTokens: 0,
    outputTokens: 0
  }
  const all: EmulatedEvent[] = []
  const queue = { next: 0 }
  const worker = async () => {
    for (;;) {
      const store = stores[queue.next]
      queue.next += 1
      if (store === undefined) return
      const events: EmulatedEvent[] = []
      const mentions = options.timelines.get(store)
      for (const mention of mentions ? mentions : []) {
        const candidates = candidatesAt(events, mention.row.time).filter(
          (event) =>
            !event.posts.some((post) => post.postId === mention.row.post.id && post.index !== mention.index) &&
            (event.conditions.length === 0 ||
              mention.event.conditions.length === 0 ||
              JSON.stringify(event.conditions) === JSON.stringify(mention.event.conditions))
        )
        try {
          const choice =
            candidates.length === 0
              ? 'new'
              : await decideLink(options.endpoint, options.cacheDir, mention, candidates, progress.stats).then(
                  (result) => {
                    progress.calls += 1
                    if (result.cached) progress.cachedCalls += 1
                    else {
                      progress.inputTokens += result.usage.input_tokens
                      progress.outputTokens += result.usage.output_tokens
                    }
                    return result.choice
                  }
                )
          const verified =
            choice === 'new' && options.verify && candidates.length > 0
              ? await verifyNew(options.verify, mention, candidates, progress)
              : undefined
          if (verified?.target) {
            applyMention(verified.target, mention, verified.record)
            progress.linked += 1
            progress.merged += 1
          } else if (choice === 'new') {
            events.push(createEmulatedEvent(mention, events.length + 1, verified?.record))
            progress.created += 1
          } else if (choice === 'none') progress.ignored += 1
          else {
            const target = candidates[Number(choice.slice(1))]
            if (target) {
              applyMention(target, mention)
              progress.linked += 1
            }
          }
        } catch (error) {
          progress.failed += 1
          options.onError?.(mention, error)
        }
        progress.mentionsDone += 1
        options.onProgress?.(progress)
      }
      all.push(...events)
      progress.storesDone += 1
    }
  }
  await Promise.all(Array.from({ length: options.concurrency }, worker))
  return { events: all.sort((a, b) => a.firstSeen - b.firstSeen), progress }
}
