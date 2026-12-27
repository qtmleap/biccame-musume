/**
 * event-group-service の冪等性テスト。
 *
 * `@/lib/prisma` を mock.module で差し替えて、createEventGroup が同一 UUID で 2 回呼ばれた際に
 * 2 度目は既存レコードを返し新規 create が走らないこと (= 冪等性) を確認する。
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { Prisma } from '@api/db/generated/prisma/client'
import type { Bindings } from '@api/types/bindings'
import dayjs from 'dayjs'
import { HTTPException } from 'hono/http-exception'
import { eventRow } from '../fixtures/event-announcement'

let findUniqueCalls = 0
let createCalls = 0
let existingRow: unknown = null
let writeError: Error | null = null
let linkedRows: (typeof eventRow)[] = []
let updateChunks: string[][] = []
let bodyChunks: string[][] = []
let batchCallSizes: number[] = []
let failChunkIndex: number | null = null
let committedIds = new Set<string>()

const rejectWrite = async () => {
  if (writeError) throw writeError
}

const prismaMock = {
  eventGroup: {
    findUnique: async () => {
      findUniqueCalls++
      return existingRow
    },
    create: async (args: { data: { id: string; title: string; sortOrder: number } }) => {
      createCalls++
      existingRow = {
        id: args.data.id,
        title: args.data.title,
        description: null,
        startDate: new Date('2026-06-30'),
        endDate: null,
        sortOrder: args.data.sortOrder,
        createdAt: new Date(),
        updatedAt: new Date(),
        _count: { events: 0 }
      }
      return existingRow
    },
    update: rejectWrite,
    delete: rejectWrite
  },
  event: {
    findMany: async (args: { where: { id?: { in: string[] } } }) => {
      const ids = args.where.id?.in
      if (ids === undefined) return linkedRows.map(({ id }) => ({ id }))
      bodyChunks.push(ids)
      return linkedRows.filter((row) => ids.includes(row.id))
    }
  },
  userEvent: {
    groupBy: async (args: { where: { eventId: { in: string[] }; status: string } }) =>
      args.where.status === 'interested'
        ? args.where.eventId.in.map((eventId) => ({ eventId, _count: { eventId: 2 } }))
        : []
  }
}

mock.module('@api/db/prisma', () => ({
  getPrisma: () => prismaMock
}))

const { createEventGroup, deleteEventGroup, getEventGroupById, setEventsGroup, updateEventGroup } = await import(
  '@api/services/event-group-service'
)

type BoundStatement = { sql: string; values: unknown[] }

const dbMock = {
  prepare: (sql: string) => ({
    bind: (...values: unknown[]): BoundStatement => ({ sql, values })
  }),
  batch: async (statements: BoundStatement[]) => {
    batchCallSizes.push(statements.length)
    const staged: string[][] = []
    for (const [index, statement] of statements.entries()) {
      expect(statement.sql).toMatch(/^UPDATE events SET group_id = \?, updated_at = \? WHERE id IN \(\?(?:,\?)*\)$/)
      if (failChunkIndex === index) throw new Error('chunk write failed')
      const ids = statement.values.slice(2).filter((value): value is string => typeof value === 'string')
      staged.push(ids)
    }
    for (const chunk of staged) {
      updateChunks.push(chunk)
      for (const id of chunk) committedIds.add(id)
    }
    return staged.map((chunk) => ({ meta: { changes: chunk.length } }))
  }
}

const env = { DB: dbMock } as unknown as Bindings

const baseRequest = {
  uuid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  title: '11周年記念名刺',
  description: '11周年記念で全店舗で配布される名刺',
  startDate: '2026-06-30T00:00:00.000Z',
  endDate: undefined,
  sortOrder: 1
}

describe('createEventGroup — 冪等性', () => {
  beforeEach(() => {
    findUniqueCalls = 0
    createCalls = 0
    existingRow = null
  })

  test('初回呼び出しは create を実行する', async () => {
    const result = await createEventGroup(env, baseRequest)

    expect(findUniqueCalls).toBe(1)
    expect(createCalls).toBe(1)
    expect(result.uuid).toBe(baseRequest.uuid)
    expect(result.title).toBe(baseRequest.title)
    expect(result.eventCount).toBe(0)
  })

  test('同一 UUID で 2 回呼び出すと 2 度目は create が走らない', async () => {
    await createEventGroup(env, baseRequest)
    const second = await createEventGroup(env, baseRequest)

    expect(findUniqueCalls).toBe(2)
    expect(createCalls).toBe(1) // 2 回目は既存を返すので create は走らない
    expect(second.uuid).toBe(baseRequest.uuid)
  })
})

describe('updateEventGroup / deleteEventGroup — 存在しない ID', () => {
  const cases = [
    { name: 'updateEventGroup', run: () => updateEventGroup(env, baseRequest) },
    { name: 'deleteEventGroup', run: () => deleteEventGroup(env, baseRequest.uuid) }
  ]

  beforeEach(() => {
    writeError = null
  })

  for (const { name, run } of cases) {
    test(`${name} は P2025 を 404 にする`, async () => {
      writeError = new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: 'test'
      })
      const error = await run().catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(HTTPException)
      expect(error).toMatchObject({ status: 404, message: 'Event group not found' })
    })

    test(`${name} は P2025 以外のエラーをそのまま伝える`, async () => {
      const original = new Error('database unavailable')
      writeError = original
      await expect(run()).rejects.toBe(original)
    })
  }
})

describe('100 件を超えるイベントの紐付け', () => {
  const ids = Array.from({ length: 129 }, () => crypto.randomUUID())

  beforeEach(() => {
    updateChunks = []
    bodyChunks = []
    batchCallSizes = []
    failChunkIndex = null
    committedIds = new Set<string>()
    existingRow = {
      id: baseRequest.uuid,
      title: baseRequest.title,
      description: null,
      startDate: dayjs(baseRequest.startDate).toDate(),
      endDate: null,
      sortOrder: 1,
      createdAt: dayjs(baseRequest.startDate).toDate(),
      updatedAt: dayjs(baseRequest.startDate).toDate(),
      _count: { events: ids.length }
    }
    linkedRows = ids.map((id) => ({ ...eventRow, id }))
  })

  test('setEventsGroup は 50 件ずつ D1 batch で原子的に更新し、重複を除いた件数を返す', async () => {
    const result = await setEventsGroup(env, baseRequest.uuid, [...ids, ids[0]])

    expect(result).toEqual({ updated: 129 })
    expect(batchCallSizes).toEqual([3])
    expect(updateChunks.map((chunk) => chunk.length)).toEqual([50, 50, 29])
    expect(updateChunks.flat()).toEqual(ids)
  })

  test('setEventsGroup は D1 batch の途中チャンク失敗時に部分コミットせず全件ロールバックする', async () => {
    failChunkIndex = 1
    await expect(setEventsGroup(env, baseRequest.uuid, ids)).rejects.toThrow('chunk write failed')
    expect(batchCallSizes).toEqual([3])
    expect(committedIds.size).toBe(0)
    expect(updateChunks).toEqual([])
  })

  test('getEventGroupById は本体を 50 件ずつ取得し、全件に集計を付ける', async () => {
    const result = await getEventGroupById(env, baseRequest.uuid)

    expect(bodyChunks.map((chunk) => chunk.length)).toEqual([50, 50, 29])
    expect(result.events.map((event) => event.uuid)).toEqual(ids)
    expect(result.events.every((event) => event.interestedCount === 2 && event.completedCount === 0)).toBe(true)
  })
})
