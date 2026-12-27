import { Database } from 'bun:sqlite'
import { describe, expect, mock, test } from 'bun:test'
import routes from '@api/routes/stats'
import type { Bindings } from '@api/types/bindings'

// Only the platform base class/storage boundary is replaced; statements execute in real SQLite.
mock.module('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      protected ctx: DurableObjectState,
      protected env: Bindings
    ) {}
  }
}))
const { MAX_DAILY_USERS, MAX_TRACKED_PATHS, OTHER_PATH, StatsDO } = await import('@api/durable-objects/stats')
type Stats = InstanceType<typeof StatsDO>

const TODAY = '2026-12-27'

class LocalStorage {
  db = new Database(':memory:')
  values = new Map<string, unknown>()
  alarms: number[] = []
  scheduled: number | null = null
  failWrites = false
  sql = {
    exec: (query: string, ...bindings: (string | number)[]) => {
      if (this.failWrites && query.startsWith('INSERT INTO stats_paths')) throw new Error('storage unavailable')
      const rows = this.db.query(query).all(...bindings)
      return { toArray: () => rows }
    }
  }
  transactionSync(callback: () => void) {
    this.db.transaction(callback)()
  }
  async get(key: string) {
    return this.values.get(key)
  }
  async delete(key: string) {
    return this.values.delete(key)
  }
  async getAlarm() {
    return this.scheduled
  }
  async setAlarm(time: number) {
    this.alarms.push(time)
    this.scheduled = time
  }
  count(table: string) {
    return this.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).all()[0].n
  }
}

const start = async (storage: LocalStorage): Promise<Stats> => {
  const ready: Promise<unknown>[] = []
  const ctx = { storage, blockConcurrencyWhile: (callback: () => Promise<unknown>) => ready.push(callback()) }
  const stats: Stats = Reflect.construct(StatsDO, [ctx, {}])
  await Promise.all(ready)
  return stats
}
const fire = async (storage: LocalStorage, stats: Stats) => {
  // Cloudflare consumes the scheduled alarm before invoking the handler.
  storage.scheduled = null
  await stats.alarm()
}

describe('POST /api/stats', () => {
  const post = async (body: string, headers: Record<string, string> = {}, success = true) => {
    const increment = mock(async (_input: { path: string; dateKey: string; userKey?: string }) => {})
    const limit = mock(async (_input: { key: string }) => ({ success }))
    const response = await routes.request(
      '/',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body },
      {
        ENVIRONMENT: 'prod',
        RATE_LIMITER: { limit },
        STATS: { idFromName: (name: string) => name, get: () => ({ increment }) }
      },
      { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }
    )
    return { response, increment, limit }
  }
  const ip = { 'CF-Connecting-IP': '203.0.113.4' }
  const track = (path: string) => post(JSON.stringify({ path }), ip)

  test('strips query and hash before recording', async () => {
    for (const path of ['/events?utm=1#top', '/events#top?x', `/events?${'q'.repeat(500)}`]) {
      const { response, increment, limit } = await track(path)
      expect(response.status).toBe(200)
      expect(increment.mock.calls[0][0].path).toBe('/events')
      expect(limit).toHaveBeenCalledWith({ key: 'stats:203.0.113.4' })
    }
  })

  test('path limit is 256 UTF-8 bytes, not characters', async () => {
    expect((await track(`/${'あ'.repeat(85)}`)).response.status).toBe(200)
    const { response, increment } = await track(`/${'あ'.repeat(86)}`)
    expect(response.status).toBe(400)
    expect(increment).not.toHaveBeenCalled()
  })

  test('rejects relative paths, control characters and missing bodies', async () => {
    for (const path of ['', 'events', OTHER_PATH, '/a\n', '/a\u0000b', '/a\u007f', '/a?\u0001']) {
      const { response, increment } = await track(path)
      expect(response.status).toBe(400)
      expect(increment).not.toHaveBeenCalled()
    }
    const response = await routes.request('/', { method: 'POST' }, { ENVIRONMENT: 'local', RATE_LIMITER: allowAll })
    expect(response.status).toBe(400)
  })

  test('measures real UTF-8 bytes instead of trusting Content-Length', async () => {
    const body = JSON.stringify({ path: '/', padding: 'あ'.repeat(700) })
    expect(body.length).toBeLessThan(2048)
    const { response, increment } = await post(body, { ...ip, 'Content-Length': '1' })
    expect(response.status).toBe(413)
    expect(increment).not.toHaveBeenCalled()
    const small = JSON.stringify({ path: '/' })
    expect((await post(small.padEnd(2048), ip)).response.status).toBe(200)
    expect((await post(small.padEnd(2049), ip)).response.status).toBe(413)
  })

  test('rate limit → 429 and spoofable IP headers → 403', async () => {
    const body = JSON.stringify({ path: '/' })
    const limited = await post(body, ip, false)
    expect(limited.response.status).toBe(429)
    expect(limited.increment).not.toHaveBeenCalled()
    const spoofed = await post(body, { 'X-Forwarded-For': '203.0.113.4' })
    expect(spoofed.response.status).toBe(403)
    expect(spoofed.limit).not.toHaveBeenCalled()
  })
})
const allowAll = { limit: async () => ({ success: true }) }

describe('StatsDO', () => {
  test('persists counters and unique users across reload', async () => {
    const storage = new LocalStorage()
    const stats = await start(storage)
    await stats.increment({ path: '/', dateKey: TODAY, userKey: 'a' })
    await stats.increment({ path: '/', dateKey: TODAY, userKey: 'a' })
    await stats.increment({ path: '/events', dateKey: TODAY, userKey: 'b' })
    await fire(storage, stats)
    const reloaded = await start(storage)
    expect(await reloaded.snapshot({ dateKey: TODAY })).toEqual({ total: 3, today: 3, todayUserCount: 2 })
    await reloaded.increment({ path: '/', dateKey: TODAY, userKey: 'a' })
    await fire(storage, reloaded)
    const again = await start(storage)
    expect(await again.snapshot({ dateKey: TODAY })).toEqual({ total: 4, today: 4, todayUserCount: 2 })
    expect(await again.getPathCount({ path: '/' })).toBe(3)
    expect(storage.values.size).toBe(0)
  })

  test('schedules one alarm per dirty batch and none while clean', async () => {
    const storage = new LocalStorage()
    storage.scheduled = 1 // alarm inherited from the always-armed implementation
    const stats = await start(storage)
    await fire(storage, stats)
    await stats.snapshot({ dateKey: TODAY })
    expect(storage.alarms).toEqual([])
    await Promise.all(['/', '/a', '/b'].map((path) => stats.increment({ path, dateKey: TODAY })))
    // 正常時は increment 内で同期永続化するため alarm を予約せず、再起動後も値が残る。
    expect(storage.alarms).toEqual([])
    expect(storage.scheduled).toBeNull()
    const reloaded = await start(storage)
    expect(await reloaded.snapshot({ dateKey: TODAY })).toEqual({ total: 3, today: 3, todayUserCount: 0 })
    expect(await reloaded.getPathCount({ path: '/a' })).toBe(1)
  })

  test('collapses paths beyond the cap without losing totals', async () => {
    const storage = new LocalStorage()
    const stats = await start(storage)
    const extra = 25
    for (const index of Array(MAX_TRACKED_PATHS - 1 + extra).keys()) {
      await stats.increment({ path: `/p/${index}`, dateKey: TODAY })
    }
    await stats.increment({ path: '/p/0', dateKey: TODAY })
    await fire(storage, stats)
    expect(storage.count('stats_paths')).toBe(MAX_TRACKED_PATHS)
    const reloaded = await start(storage)
    expect(await reloaded.getPathCount({ path: OTHER_PATH })).toBe(extra)
    expect(await reloaded.getPathCount({ path: '/p/0' })).toBe(2)
    expect((await reloaded.snapshot({ dateKey: TODAY })).total).toBe(MAX_TRACKED_PATHS + extra)
  })

  test('caps unique users per day and drops days beyond retention', async () => {
    const storage = new LocalStorage()
    const stats = await start(storage)
    for (const index of Array(MAX_DAILY_USERS + 5).keys()) {
      await stats.increment({ path: '/', dateKey: '2026-12-01', userKey: `${index}` })
    }
    await fire(storage, stats)
    expect(storage.count('stats_daily_users')).toBe(MAX_DAILY_USERS)
    for (const day of [2, 3, 4, 5, 6, 7, 8]) {
      await stats.increment({ path: '/', dateKey: `2026-12-0${day}`, userKey: 'a' })
    }
    await fire(storage, stats)
    expect(storage.count('stats_daily')).toBe(7)
    expect(storage.count('stats_daily_users')).toBe(7)
    expect((await stats.snapshot({ dateKey: '2026-12-01' })).today).toBe(0)
  })

  test('failed flush rolls back and is retried without loss', async () => {
    const storage = new LocalStorage()
    const stats = await start(storage)
    storage.failWrites = true
    await expect(stats.increment({ path: '/', dateKey: TODAY, userKey: 'a' })).rejects.toThrow('storage unavailable')
    expect(storage.count('stats_total')).toBe(0)
    expect(storage.alarms).toHaveLength(1)
    storage.failWrites = false
    await fire(storage, stats)
    const reloaded = await start(storage)
    expect(await reloaded.snapshot({ dateKey: TODAY })).toEqual({ total: 1, today: 1, todayUserCount: 1 })
  })

  test('migrates the legacy snapshot once and preserves it for rollback without overwriting newer rows', async () => {
    const storage = new LocalStorage()
    const legacy = {
      total: 10,
      daily: { [TODAY]: 4 },
      paths: { '/': 5, '/?a=1': 2, [`/${'x'.repeat(300)}`]: 3 },
      dailyUsers: { [TODAY]: ['a', 'b'] }
    }
    storage.values.set('snapshot', legacy)
    const stats = await start(storage)
    expect(storage.values.has('snapshot')).toBe(true)
    expect(storage.alarms).toEqual([])
    await stats.increment({ path: '/', dateKey: TODAY, userKey: 'a' })
    const reloaded = await start(storage)
    expect(await reloaded.snapshot({ dateKey: TODAY })).toEqual({ total: 11, today: 5, todayUserCount: 2 })
    expect(await reloaded.getPathCount({ path: '/' })).toBe(8)
    expect(await reloaded.getPathCount({ path: OTHER_PATH })).toBe(3)
    expect(storage.values.has('snapshot')).toBe(true)
  })
})
