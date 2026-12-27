import { DurableObject } from 'cloudflare:workers'
import type { Bindings } from '@api/types/bindings'
import { TrackPageViewSchema } from '@biccame/shared/schemas/stats.dto'
import dayjs from 'dayjs'

// 変更後、alarm() で SQLite へ書き込むまでの間隔。
// in-memory increment は O(1)、変更があるときだけ保存を予約する。
const ALARM_INTERVAL_MS = 5_000

// 過去 N 日分の日別集計とユニークユーザーのみ保持し、それより古い行は保存時に消す。
const DAILY_RETENTION_DAYS = 7

/**
 * 個別に数えるパスの上限。超えた分は {@link OTHER_PATH} にまとめる。
 * イベント詳細（/events/<uuid>）ごとの閲覧数を画面に出すため、実在ページ数より十分大きくする。
 */
export const MAX_TRACKED_PATHS = 5_000

/** 上限を超えたパスの集計先。先頭が / でないため、実在のパスとは衝突しない。 */
export const OTHER_PATH = '__other__'

/** 1 日に記録するユニークユーザーの上限。超えた分はユニーク数に加えない。 */
export const MAX_DAILY_USERS = 10_000

/** 旧実装が KV の 'snapshot' キー 1 つに保存していた形 */
type LegacySnapshot = {
  total: number
  daily: Record<string, number>
  paths: Record<string, number>
  dailyUsers: Record<string, string[]>
}

type DailyCount = { views: number; users: number }

export type StatsSnapshot = {
  total: number
  today: number
  todayUserCount: number
}

/**
 * StatsDO — ページビュー / 本日のユニークユーザー数を atomically に集計する DO。
 *
 * 設計: `idFromName('global')` で単一インスタンスを使う。in-memory state を RPC で更新し、
 * 変更後 {@link ALARM_INTERVAL_MS} の alarm() で変わった行だけを SQLite へ書く。
 * 1 つの値に全件を詰めないため値サイズの上限に達さず、パス数・ユーザー数にも上限がある。
 * 変更が無いときは alarm を予約せず、DO が休止できるようにする。
 */
export class StatsDO extends DurableObject<Bindings> {
  private total = 0
  private daily = new Map<string, DailyCount>()
  private paths = new Map<string, number>()
  private dirty = false
  // 前回の保存以降に変わった行。保存が成功するまで消さない。
  private dirtyDates = new Set<string>()
  private dirtyPaths = new Set<string>()
  private pendingUsers = new Map<string, Set<string>>()
  private schedulingFlush?: Promise<void>

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.createTables()
      const migrated = this.load()
      const legacy = await ctx.storage.get<LegacySnapshot>('snapshot')
      if (legacy === undefined) return
      // 取り込み済みのときは古い snapshot を再適用しない。ロールバック時の損失を防ぐためキーは残す。
      if (!migrated) {
        this.importLegacy(legacy)
        this.flush()
      }
    })
  }

  async increment(input: { path: string; dateKey: string; userKey?: string }): Promise<void> {
    const { path, dateKey, userKey } = input
    this.total += 1
    this.addPathViews(path, 1)
    const day = this.getDaily(dateKey)
    const isNewUser = userKey !== undefined && this.addUser(dateKey, userKey, day.users)
    this.daily.set(dateKey, { views: day.views + 1, users: isNewUser ? day.users + 1 : day.users })
    this.dirtyDates.add(dateKey)
    this.dirty = true
    try {
      this.flush()
    } catch (error) {
      await this.scheduleFlush()
      throw error
    }
  }

  async snapshot(input: { dateKey: string }): Promise<StatsSnapshot> {
    const day = this.getDaily(input.dateKey)
    return { total: this.total, today: day.views, todayUserCount: day.users }
  }

  async getPathCount(input: { path: string }): Promise<number> {
    const count = this.paths.get(input.path)
    return count === undefined ? 0 : count
  }

  override async alarm(): Promise<void> {
    if (!this.dirty) return
    // 失敗は throw し、Cloudflare の alarm retry に任せる。dirty は残る。
    this.flush()
  }

  private getDaily(dateKey: string): DailyCount {
    const day = this.daily.get(dateKey)
    return day === undefined ? { views: 0, users: 0 } : day
  }

  private addPathViews(path: string, views: number): void {
    // 集計先の 1 行を含めて上限に収める。
    const tracked = this.paths.has(path) || this.paths.size < MAX_TRACKED_PATHS - 1
    const key = tracked ? path : OTHER_PATH
    const current = this.paths.get(key)
    this.paths.set(key, current === undefined ? views : current + views)
    this.dirtyPaths.add(key)
  }

  /** その日の初回アクセスなら保存待ちに加えて true を返す。 */
  private addUser(dateKey: string, userKey: string, userCount: number): boolean {
    if (userCount >= MAX_DAILY_USERS) return false
    const current = this.pendingUsers.get(dateKey)
    const pending = current === undefined ? new Set<string>() : current
    if (pending.has(userKey)) return false
    const stored = this.ctx.storage.sql
      .exec('SELECT 1 FROM stats_daily_users WHERE date_key = ? AND user_key = ?', dateKey, userKey)
      .toArray()
    if (stored.length > 0) return false
    pending.add(userKey)
    this.pendingUsers.set(dateKey, pending)
    return true
  }

  private scheduleFlush(): Promise<void> {
    // 同時に来た変更は同じ予約を待ち、既存の alarm の時刻を延長しない。
    if (this.schedulingFlush) return this.schedulingFlush
    this.schedulingFlush = (async () => {
      const existingAlarm = await this.ctx.storage.getAlarm()
      if (existingAlarm === null) {
        await this.ctx.storage.setAlarm(dayjs().valueOf() + ALARM_INTERVAL_MS)
      }
    })().finally(() => {
      this.schedulingFlush = undefined
    })
    return this.schedulingFlush
  }

  private createTables(): void {
    const { sql } = this.ctx.storage
    sql.exec('CREATE TABLE IF NOT EXISTS stats_total (id INTEGER PRIMARY KEY CHECK (id = 1), views INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS stats_paths (path TEXT PRIMARY KEY, views INTEGER NOT NULL) WITHOUT ROWID')
    sql.exec(
      `CREATE TABLE IF NOT EXISTS stats_daily (
        date_key TEXT PRIMARY KEY,
        views INTEGER NOT NULL,
        users INTEGER NOT NULL
      ) WITHOUT ROWID`
    )
    sql.exec(
      `CREATE TABLE IF NOT EXISTS stats_daily_users (
        date_key TEXT NOT NULL,
        user_key TEXT NOT NULL,
        PRIMARY KEY (date_key, user_key)
      ) WITHOUT ROWID`
    )
  }

  /** 保存済みの集計を読み込む。一度も保存していなければ false を返す。 */
  private load(): boolean {
    const { sql } = this.ctx.storage
    const totals = sql.exec<{ views: number }>('SELECT views FROM stats_total').toArray()
    if (totals.length === 0) return false
    this.total = totals[0].views
    this.paths = new Map(
      sql
        .exec<{ path: string; views: number }>('SELECT path, views FROM stats_paths')
        .toArray()
        .map((row) => [row.path, row.views])
    )
    this.daily = new Map(
      sql
        .exec<{ date_key: string; views: number; users: number }>('SELECT date_key, views, users FROM stats_daily')
        .toArray()
        .map((row) => [row.date_key, { views: row.views, users: row.users }])
    )
    return true
  }

  /** 旧形式の集計を現在の上限に合わせて取り込む。閲覧数の多いパスを優先して個別に残す。 */
  private importLegacy(legacy: LegacySnapshot): void {
    this.total = legacy.total
    const ranked = Object.entries(legacy.paths).sort(([, a], [, b]) => b - a)
    for (const [path, views] of ranked) {
      const parsed = TrackPageViewSchema.shape.path.safeParse(path)
      this.addPathViews(parsed.success ? parsed.data : OTHER_PATH, views)
    }
    for (const [dateKey, views] of Object.entries(legacy.daily)) {
      const userKeys = dateKey in legacy.dailyUsers ? legacy.dailyUsers[dateKey] : []
      const users = new Set(userKeys.slice(0, MAX_DAILY_USERS))
      this.daily.set(dateKey, { views, users: users.size })
      this.pendingUsers.set(dateKey, users)
      this.dirtyDates.add(dateKey)
    }
    this.dirty = true
  }

  /** 変わった行をまとめて保存する。同期処理のため、保存中に別の increment は割り込まない。 */
  private flush(): void {
    const { sql } = this.ctx.storage
    const keptDates = [...this.daily.keys()].sort().slice(-DAILY_RETENTION_DAYS)
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        'INSERT INTO stats_total (id, views) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET views = excluded.views',
        this.total
      )
      for (const path of this.dirtyPaths) {
        const views = this.paths.get(path)
        if (views === undefined) continue
        sql.exec(
          'INSERT INTO stats_paths (path, views) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET views = excluded.views',
          path,
          views
        )
      }
      for (const dateKey of this.dirtyDates) {
        const { views, users } = this.getDaily(dateKey)
        sql.exec(
          `INSERT INTO stats_daily (date_key, views, users) VALUES (?, ?, ?)
           ON CONFLICT (date_key) DO UPDATE SET views = excluded.views, users = excluded.users`,
          dateKey,
          views,
          users
        )
      }
      for (const [dateKey, userKeys] of this.pendingUsers) {
        for (const userKey of userKeys) {
          sql.exec('INSERT OR IGNORE INTO stats_daily_users (date_key, user_key) VALUES (?, ?)', dateKey, userKey)
        }
      }
      if (keptDates.length > 0) {
        sql.exec('DELETE FROM stats_daily WHERE date_key < ?', keptDates[0])
        sql.exec('DELETE FROM stats_daily_users WHERE date_key < ?', keptDates[0])
      }
    })
    for (const dateKey of [...this.daily.keys()]) {
      if (!keptDates.includes(dateKey)) this.daily.delete(dateKey)
    }
    this.dirtyPaths.clear()
    this.dirtyDates.clear()
    this.pendingUsers.clear()
    this.dirty = false
  }
}
