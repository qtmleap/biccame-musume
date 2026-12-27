import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { Prisma, type PrismaClient } from '@api/db/generated/prisma/client'
import * as prismaModule from '@api/db/prisma'
import {
  createEvent,
  deleteEvent,
  getEventsEndingInWeek,
  getEventsEndingToday,
  getEventsStartingToday,
  updateEvent
} from '@api/services/event-service'
import type { Bindings } from '@api/types/bindings'
import dayjs from 'dayjs'
import { HTTPException } from 'hono/http-exception'
import { eventRequest, eventRow, makeEventPrisma, uniqueError } from '../fixtures/event-announcement'

const env = {} as Bindings
let prisma: ReturnType<typeof makeEventPrisma>
let prismaSpy: ReturnType<typeof spyOn>
beforeEach(() => {
  prisma = makeEventPrisma()
  prismaSpy = spyOn(prismaModule, 'getPrisma').mockReturnValue(prisma as unknown as PrismaClient)
})
afterEach(() => prismaSpy.mockRestore())

describe('createEvent — 冪等性', () => {
  test('same_uuid_has_one_creator', async () => {
    const first = await createEvent(env, eventRequest)
    const second = await createEvent(env, eventRequest)
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.event.uuid).toBe(eventRequest.uuid)
    expect(second.event.title).toBe(eventRequest.title)
    expect(prisma.event.create).toHaveBeenCalledTimes(1)
    expect(prisma.event.findUnique).toHaveBeenCalledTimes(2)
  })

  test('concurrent_uuid_has_one_creator', async () => {
    const results = await Promise.allSettled([createEvent(env, eventRequest), createEvent(env, eventRequest)])
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
    const events = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    expect(events.map((result) => result.created).sort()).toEqual([false, true])
    expect(events.map((result) => result.event.uuid)).toEqual([eventRow.id, eventRow.id])
    expect(prisma.event.create).toHaveBeenCalledTimes(2)
  })

  test('unrelated_database_errors_propagate', async () => {
    const error = new Error('database unavailable')
    prisma.event.create.mockRejectedValueOnce(error)
    await expect(createEvent(env, eventRequest)).rejects.toBe(error)
    expect(prisma.event.findUnique).toHaveBeenCalledTimes(1)
  })

  test('unique_conflict_without_existing_uuid_propagates', async () => {
    const error = uniqueError()
    prisma.event.create.mockRejectedValueOnce(error)
    await expect(createEvent(env, eventRequest)).rejects.toBe(error)
  })
})

const notFoundError = () =>
  new Prisma.PrismaClientKnownRequestError('Record not found', { code: 'P2025', clientVersion: 'test' })

describe('updateEvent / deleteEvent — 存在しない ID', () => {
  const cases = [
    { name: 'updateEvent', run: () => updateEvent(env, eventRequest) },
    { name: 'deleteEvent', run: () => deleteEvent(env, eventRequest.uuid) }
  ]
  const rejectWith = (error: Error) => {
    const reject = async () => {
      throw error
    }
    prismaSpy.mockReturnValue({ event: { update: reject, delete: reject } })
  }

  for (const { name, run } of cases) {
    test(`${name} は P2025 を 404 にする`, async () => {
      rejectWith(notFoundError())
      const error = await run().catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(HTTPException)
      expect(error).toMatchObject({ status: 404, message: 'Event not found' })
    })

    test(`${name} は P2025 以外のエラーをそのまま伝える`, async () => {
      const original = uniqueError()
      rejectWith(original)
      await expect(run()).rejects.toBe(original)
    })
  }
})

describe('開始・終了イベント — 100 件を超える場合は本体を分けて取得する', () => {
  const now = dayjs('2026-01-15T03:00:00Z')
  const rows = Array.from({ length: 129 }, (_, index) => ({ ...eventRow, id: crypto.randomUUID(), title: `${index}` }))
  type FindManyArgs = { where?: { id?: { in: string[] } }; select?: unknown; orderBy?: unknown }
  // ID だけの問い合わせは rows の順を返し、本体の問い合わせは順序を崩して返す。
  const findMany = mock(async (args: FindManyArgs) => {
    const ids = args.where?.id?.in
    return ids === undefined ? rows.map(({ id }) => ({ id })) : rows.filter((row) => ids.includes(row.id)).toReversed()
  })

  const cases = [
    { name: 'getEventsStartingToday', run: () => getEventsStartingToday(env, now.toDate()) },
    { name: 'getEventsEndingToday', run: () => getEventsEndingToday(env, now.toDate()) },
    {
      name: 'getEventsEndingInWeek',
      run: () => getEventsEndingInWeek(env, now.toISOString(), now.add(7, 'day').toISOString())
    }
  ]

  for (const { name, run } of cases) {
    test(`${name} は 50 件ずつ取得し、開始日昇順の並びを保つ`, async () => {
      findMany.mockClear()
      prismaSpy.mockReturnValue({ event: { findMany } })
      const events = await run()
      expect(events.map((event) => event.uuid)).toEqual(rows.map((row) => row.id))
      const [idQuery, ...bodyQueries] = findMany.mock.calls.map(([args]) => args)
      expect(idQuery).toMatchObject({ select: { id: true }, orderBy: { startDate: 'asc' } })
      expect(bodyQueries.map((args) => args.where?.id?.in.length)).toEqual([50, 50, 29])
    })
  }
})
