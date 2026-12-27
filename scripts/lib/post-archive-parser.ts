import dayjs from 'dayjs'
import { type ArchivedPost, type ArchiveSource, asJsonObject, asString, type JsonObject } from './post-archive-types'

// `??` と同じく null と undefined だけを飛ばす。
const firstPresent = (...values: unknown[]) => values.find((value) => value !== null && value !== undefined)
const isSafeField = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[_A-Za-z][_0-9A-Za-z]*$/.test(value) &&
  !['__proto__', 'constructor', 'prototype'].includes(value)
// エラーの path を data 上でたどり、指す値が欠けている（null / 未定義 / 末端キーなし）ことを確かめる。
const isOmittedLeaf = (value: unknown, path: unknown[], index: number): boolean => {
  if (index >= path.length) return value === null || value === undefined
  const part = path[index]
  if (Array.isArray(value)) {
    if (typeof part !== 'number' || !Number.isSafeInteger(part) || part < 0 || part >= value.length) return false
    return isOmittedLeaf(value[part], path, index + 1)
  }
  const current = asJsonObject(value)
  if (!isSafeField(part)) return false
  if (!Object.hasOwn(current, part)) return index === path.length - 1
  return isOmittedLeaf(current[part], path, index + 1)
}
// Observed empty List failures can retry without adopting partial data or advancing the cursor.
export const isListEmptyFailure = (response: unknown): 'list_dependency' | 'list_over_capacity' | undefined => {
  const onlyKeys = (value: JsonObject, keys: string[]) =>
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  try {
    const root = asJsonObject(response)
    if (!onlyKeys(root, ['data', 'errors']) || !Array.isArray(root.errors) || root.errors.length !== 1) return
    const data = asJsonObject(root.data)
    const list = asJsonObject(data.list)
    if (
      !onlyKeys(data, ['list']) ||
      !onlyKeys(list, ['tweets_timeline']) ||
      Object.keys(asJsonObject(list.tweets_timeline)).length !== 0
    )
      return
    const error = asJsonObject(root.errors[0])
    const extensions = asJsonObject(error.extensions)
    const classification =
      error.kind === 'Operational' && error.name === 'DependencyError'
        ? 'list_dependency'
        : error.kind === 'ServiceLevel' && error.name === 'DownstreamOverCapacityError'
          ? 'list_over_capacity'
          : undefined
    return classification &&
      [error, extensions].every(
        (value) => value.kind === error.kind && value.name === error.name && value.source === 'Server'
      ) &&
      Array.isArray(error.path) &&
      error.path.length === 3 &&
      error.path.every((part, index) => part === ['list', 'tweets_timeline', 'timeline'][index])
      ? classification
      : undefined
  } catch {
    return
  }
}
// Deadline pages are incomplete: retry their cursor without consuming any returned tweet or cursor.
export const isListDeadlineError = (response: unknown): boolean => {
  const keys = (value: JsonObject, required: string[], optional: string[] = []) =>
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  try {
    const root = asJsonObject(response)
    if (
      !keys(root, ['data', 'errors']) ||
      !Array.isArray(root.errors) ||
      !root.errors.length ||
      root.errors.length > 10000
    )
      return false
    const data = asJsonObject(root.data)
    const list = asJsonObject(data.list)
    const tweetsTimeline = asJsonObject(list.tweets_timeline)
    const timeline = asJsonObject(tweetsTimeline.timeline)
    if (
      !keys(data, ['list']) ||
      !keys(list, ['tweets_timeline']) ||
      !keys(tweetsTimeline, ['timeline']) ||
      !keys(timeline, ['instructions'], ['metadata']) ||
      !Array.isArray(timeline.instructions) ||
      !timeline.instructions.length
    )
      return false
    if (timeline.metadata !== undefined) {
      const metadata = asJsonObject(timeline.metadata)
      const scribe = asJsonObject(metadata.scribeConfig)
      if (!keys(metadata, ['scribeConfig']) || !keys(scribe, ['page']) || typeof scribe.page !== 'string') return false
    }
    if (
      !timeline.instructions.every((raw) => {
        const instruction = asJsonObject(raw)
        return (
          keys(instruction, ['type', 'entries']) &&
          instruction.type === 'TimelineAddEntries' &&
          Array.isArray(instruction.entries)
        )
      })
    )
      return false
    return root.errors.every((raw) => {
      const error = asJsonObject(raw)
      const extensions = asJsonObject(error.extensions)
      if (
        !keys(error, ['kind', 'name', 'source', 'extensions', 'path'], ['message', 'locations']) ||
        !keys(extensions, ['kind', 'name', 'source']) ||
        ![error, extensions].every(
          (value) => value.kind === 'ServiceLevel' && value.name === 'DeadlineExceeded' && value.source === 'Server'
        ) ||
        !Array.isArray(error.path) ||
        error.path.length < 15 ||
        error.path.length > 32
      )
        return false
      const path = error.path
      const prefix = [
        'list',
        'tweets_timeline',
        'timeline',
        'instructions',
        undefined,
        'entries',
        undefined,
        'content',
        'itemContent',
        'tweet_results',
        'result'
      ]
      if (
        !prefix.every((part, index) =>
          index === 4 || index === 6
            ? typeof path[index] === 'number' && Number.isSafeInteger(path[index]) && path[index] >= 0
            : path[index] === part
        )
      )
        return false
      const fieldBranch =
        [
          ['legacy', 'retweeted_status_result', 'result'],
          ['core', 'user_results', 'result']
        ].some((branch) => branch.every((part, index) => path[index + 11] === part)) && isSafeField(path[14])
      const mediaBranch =
        path.length === 18 &&
        path[11] === 'legacy' &&
        (path[12] === 'entities' || path[12] === 'extended_entities') &&
        path[13] === 'media' &&
        typeof path[14] === 'number' &&
        Number.isSafeInteger(path[14]) &&
        path[14] >= 0 &&
        path[15] === 'media_results' &&
        path[16] === 'result' &&
        path[17] === 'watch_info'
      if (!fieldBranch && !mediaBranch) return false
      return isOmittedLeaf(data, path, 0)
    })
  } catch {
    return false
  }
}
export const parseArchivePage = (response: unknown, source: ArchiveSource = 'search') => {
  const posts: ArchivedPost[] = []
  const cursors: string[] = []
  const root = asJsonObject(response)
  if (root.errors) throw new Error('Unsupported payload')
  const data = asJsonObject(root.data)
  const timeline =
    source === 'list'
      ? asJsonObject(asJsonObject(asJsonObject(data.list).tweets_timeline).timeline)
      : asJsonObject(asJsonObject(asJsonObject(data.search_by_raw_query).search_timeline).timeline)
  if (!Array.isArray(timeline.instructions)) throw new Error('Unsupported payload')
  const instructions = timeline.instructions
  const oldestTopLevel: string[] = []
  const visit = (value: unknown, topLevel = false): void => {
    const entry = asJsonObject(value)
    const content = asJsonObject(firstPresent(entry.content, entry.item, entry))
    if (content.cursorType) {
      asString(content.value)
      if (content.cursorType === 'Bottom') cursors.push(asString(content.value))
      else if (content.cursorType !== 'Top') throw new Error('Unsupported cursor')
      return
    }
    if (Array.isArray(content.items)) {
      for (const item of content.items) visit(item)
      return
    }
    const item = asJsonObject(firstPresent(content.itemContent, content))
    const original = asJsonObject(asJsonObject(item.tweet_results).result)
    const result = original.__typename === 'TweetWithVisibilityResults' ? asJsonObject(original.tweet) : original
    if (result.__typename && result.__typename !== 'Tweet') throw new Error('Inaccessible tweet')
    const legacy = asJsonObject(result.legacy)
    const user = asJsonObject(asJsonObject(asJsonObject(result.core).user_results).result)
    const userCore = asJsonObject(firstPresent(user.core, user.legacy))
    const id = asString(legacy.id_str)
    if (!/^\d+$/.test(id)) throw new Error('Unsupported tweet ID')
    // Date.parse は Date コンストラクタと同じ解釈になる（dayjs の独自パースは日付だけの文字列をローカル時刻にする）。
    const created = Date.parse(asString(legacy.created_at))
    if (!Number.isFinite(created)) throw new Error('Unsupported timestamp')
    const createdAt = dayjs(created).toISOString()
    if (topLevel) oldestTopLevel.push(createdAt)
    let text = asString(legacy.full_text, true)
    if (result.note_tweet)
      text = asString(asJsonObject(asJsonObject(asJsonObject(result.note_tweet).note_tweet_results).result).text)
    const screenName = asString(userCore.screen_name)
    const entities = legacy.entities ? asJsonObject(legacy.entities) : {}
    const hashtags = firstPresent(entities.hashtags, [])
    if (!Array.isArray(hashtags)) throw new Error('Unsupported hashtags')
    posts.push({
      id,
      createdAt,
      text,
      author: {
        ...(typeof user.rest_id === 'string' ? { id: user.rest_id } : {}),
        name: asString(userCore.name, true),
        screenName
      },
      ...(typeof legacy.in_reply_to_status_id_str === 'string'
        ? { replyToStatusId: legacy.in_reply_to_status_id_str }
        : {}),
      ...(typeof legacy.in_reply_to_user_id_str === 'string' ? { replyToUserId: legacy.in_reply_to_user_id_str } : {}),
      hashtags: hashtags.map((tag) => asString(asJsonObject(tag).text)),
      url: `https://x.com/${screenName}/status/${id}`,
      raw: original
    })
  }
  // 命令ごとに「認識できたか」「Bottom で打ち切られたか」を返す。
  const applyInstruction = (raw: unknown) => {
    const instruction = asJsonObject(raw)
    if (Array.isArray(instruction.entries) && (!instruction.type || instruction.type === 'TimelineAddEntries')) {
      for (const entry of instruction.entries) visit(entry, true)
      return { recognized: true, terminated: false }
    }
    if (instruction.type === 'TimelineReplaceEntry' && instruction.entry) {
      visit(instruction.entry, true)
      return { recognized: true, terminated: false }
    }
    if (instruction.type === 'TimelineAddToModule' && Array.isArray(instruction.moduleItems)) {
      for (const item of instruction.moduleItems) visit(item)
      return { recognized: true, terminated: false }
    }
    if (instruction.type === 'TimelineTerminateTimeline' && ['Bottom', 'Top'].includes(String(instruction.direction))) {
      const bottom = instruction.direction === 'Bottom'
      return { recognized: bottom, terminated: bottom }
    }
    if (instruction.type !== 'TimelineClearCache') throw new Error('Unsupported instruction')
    return { recognized: false, terminated: false }
  }
  const outcomes = instructions.map(applyInstruction)
  const recognized = outcomes.some((outcome) => outcome.recognized)
  const terminated = outcomes.some((outcome) => outcome.terminated)
  if (!recognized || cursors.length > 1) throw new Error('Unsupported payload')
  const replacementPair =
    instructions.length === 2 &&
    ['Top', 'Bottom'].every((direction) => {
      const id = direction === 'Top' ? 'cursor-top-9223372036854775807' : 'cursor-bottom-0'
      return instructions.some((raw) => {
        const instruction = asJsonObject(raw)
        if (instruction.type !== 'TimelineReplaceEntry') return false
        const entry = asJsonObject(instruction.entry)
        const content = asJsonObject(entry.content)
        return (
          instruction.entry_id_to_replace === id &&
          entry.entryId === id &&
          content.cursorType === direction &&
          content.entryType === 'TimelineTimelineCursor' &&
          content.__typename === 'TimelineTimelineCursor' &&
          !content.itemContent &&
          !content.items &&
          !content.tweet_results
        )
      })
    })
  return {
    posts,
    nextCursor: terminated ? undefined : cursors[0],
    terminated,
    replacementPair,
    topLevelOldestTimestamp: oldestTopLevel.toSorted()[0]
  }
}
