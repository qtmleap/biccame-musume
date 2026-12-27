import type { Prisma } from '@api/db/generated/prisma/client'
import { getPrisma } from '@api/db/prisma'
import { isPrismaNotFoundError } from '@api/services/event-service-mutations'
import { getEventsByIds } from '@api/services/event-service-queries'
import { getEventsStats } from '@api/services/me-service'
import type { Bindings } from '@api/types/bindings'
import type { EventGroup, EventGroupDetail, EventGroupRequest } from '@biccame/shared/schemas/event-group.dto'
import dayjs from 'dayjs'
import { HTTPException } from 'hono/http-exception'

/** D1 のバインド数上限 (100) に収まるよう、一括更新する ID の単位を絞る。 */
const EVENT_ID_CHUNK_SIZE = 50

/**
 * イベントグループ一覧用の select 句。
 */
const EVENT_GROUP_LIST_SELECT = {
  id: true,
  title: true,
  description: true,
  startDate: true,
  endDate: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { events: true } }
} as const satisfies Prisma.EventGroupSelect

type EventGroupListPayload = Prisma.EventGroupGetPayload<{ select: typeof EVENT_GROUP_LIST_SELECT }>

const transform = (group: EventGroupListPayload): EventGroup => ({
  uuid: group.id,
  title: group.title,
  description: group.description ?? undefined,
  startDate: group.startDate,
  endDate: group.endDate ?? undefined,
  sortOrder: group.sortOrder,
  eventCount: group._count.events,
  createdAt: group.createdAt,
  updatedAt: group.updatedAt
})

/**
 * イベントグループ一覧を取得（sortOrder 昇順、tie-breaker は createdAt 降順）
 */
export const getEventGroups = async (env: Bindings): Promise<EventGroup[]> => {
  const prisma = getPrisma(env)
  const groups = await prisma.eventGroup.findMany({
    select: EVENT_GROUP_LIST_SELECT,
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }]
  })
  return groups.map(transform)
}

/**
 * イベントグループ詳細 + 紐付くイベント一覧 を ID から取得
 * @param includeUnverified - true の場合は未検証イベントも含む（管理画面用）
 */
export const getEventGroupById = async (
  env: Bindings,
  id: string,
  includeUnverified = false
): Promise<EventGroupDetail> => {
  const prisma = getPrisma(env)
  const group = await prisma.eventGroup.findUnique({
    where: { id },
    select: EVENT_GROUP_LIST_SELECT
  })
  if (group === null) {
    throw new HTTPException(404, { message: 'Not Found' })
  }
  // 並びは ID だけの軽いクエリで決め、関連つきの本体は ID を分けて取得する。
  const rows = await prisma.event.findMany({
    where: { groupId: group.id, ...(includeUnverified ? {} : { isVerified: true }) },
    select: { id: true },
    orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }]
  })
  const events = await getEventsByIds(
    env,
    rows.map((row) => row.id)
  )
  const stats = await getEventsStats(
    env,
    events.map((e) => e.uuid)
  )
  // 開催日昇順 → タイトル昇順 → 先頭店舗キー昇順（いずれも ja ロケール）で安定ソート。
  // 同一グループ内のタイトルがほぼ同じ前提のため、表示上は店舗順が支配的になるが、
  // タイトルが分岐する場合に同名イベントをまとめるためのキーとして組み入れる。
  const transformed = events
    .map((e) => ({
      ...e,
      interestedCount: stats[e.uuid].interestedCount,
      completedCount: stats[e.uuid].completedCount
    }))
    .sort((a, b) => {
      const dateDiff = a.startDate.getTime() - b.startDate.getTime()
      if (dateDiff !== 0) return dateDiff
      const titleDiff = a.title.localeCompare(b.title, 'ja')
      if (titleDiff !== 0) return titleDiff
      const aStore = a.stores[0] ?? ''
      const bStore = b.stores[0] ?? ''
      return aStore.localeCompare(bStore, 'ja')
    })
  return {
    ...transform(group),
    events: transformed
  }
}

const toGroupDates = (data: EventGroupRequest) => ({
  startDate: dayjs(data.startDate).toDate(),
  endDate: data.endDate ? dayjs(data.endDate).toDate() : null
})

/**
 * イベントグループを新規作成
 * 同一 UUID が存在する場合は既存を返す（冪等性）
 */
export const createEventGroup = async (env: Bindings, data: EventGroupRequest): Promise<EventGroup> => {
  const prisma = getPrisma(env)
  const existing = await prisma.eventGroup.findUnique({
    where: { id: data.uuid },
    select: EVENT_GROUP_LIST_SELECT
  })
  if (existing) {
    return transform(existing)
  }
  const group = await prisma.eventGroup.create({
    data: {
      id: data.uuid,
      title: data.title,
      description: data.description ?? null,
      sortOrder: data.sortOrder,
      ...toGroupDates(data)
    },
    select: EVENT_GROUP_LIST_SELECT
  })
  return transform(group)
}

/**
 * イベントグループを更新
 */
export const updateEventGroup = async (env: Bindings, data: EventGroupRequest): Promise<EventGroup> => {
  const prisma = getPrisma(env)
  try {
    const group = await prisma.eventGroup.update({
      where: { id: data.uuid },
      data: {
        title: data.title,
        description: data.description ?? null,
        sortOrder: data.sortOrder,
        ...toGroupDates(data)
      },
      select: EVENT_GROUP_LIST_SELECT
    })
    return transform(group)
  } catch (error) {
    if (isPrismaNotFoundError(error)) throw new HTTPException(404, { message: 'Event group not found' })
    throw error
  }
}

/**
 * 指定の Event 群を 1 つの EventGroup に一括で紐付ける（または groupId をクリア）
 * @param env - Cloudflare Workers 環境変数
 * @param groupId - 紐付ける EventGroup の UUID。null の場合は対象 Event の所属を解除
 * @param eventIds - 対象の Event UUID 配列
 * @returns 更新件数
 */
export const setEventsGroup = async (
  env: Bindings,
  groupId: string | null,
  eventIds: string[]
): Promise<{ updated: number }> => {
  if (eventIds.length === 0) return { updated: 0 }
  const prisma = getPrisma(env)
  if (groupId !== null) {
    const group = await prisma.eventGroup.findUnique({ where: { id: groupId }, select: { id: true } })
    if (group === null) {
      throw new HTTPException(404, { message: 'Event group not found' })
    }
  }
  // @prisma/adapter-d1 は $transaction を原子的に実行しないため、全チャンクを D1 の env.DB.batch で原子的に更新する。
  const uniqueIds = [...new Set(eventIds)]
  const updatedAt = dayjs().toISOString()
  const statements = Array.from(
    { length: Math.ceil(uniqueIds.length / EVENT_ID_CHUNK_SIZE) },
    (_, index) => index * EVENT_ID_CHUNK_SIZE
  ).map((offset) => {
    const chunk = uniqueIds.slice(offset, offset + EVENT_ID_CHUNK_SIZE)
    const placeholders = chunk.map(() => '?').join(',')
    return env.DB.prepare(`UPDATE events SET group_id = ?, updated_at = ? WHERE id IN (${placeholders})`).bind(
      groupId,
      updatedAt,
      ...chunk
    )
  })
  const results = await env.DB.batch(statements)
  return { updated: results.reduce((total, result) => total + result.meta.changes, 0) }
}

/**
 * イベントグループを削除
 * 紐付く Event は schema の onDelete: SetNull により group_id が null になる
 */
export const deleteEventGroup = async (env: Bindings, id: string): Promise<null> => {
  const prisma = getPrisma(env)
  try {
    await prisma.eventGroup.delete({ where: { id } })
  } catch (error) {
    if (isPrismaNotFoundError(error)) throw new HTTPException(404, { message: 'Event group not found' })
    throw error
  }
  return null
}
