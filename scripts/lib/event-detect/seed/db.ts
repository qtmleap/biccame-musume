import { Database } from 'bun:sqlite'
import { existsSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { z } from 'zod'
import { jstDayOf, storeDayKey } from './dates'

// seed のローカル D1 の読み書き: 開く・列の確認・既存行の照合・INSERT・バックアップ。

const LOCAL_STATE = /(?:^|[\\/])\.wrangler[\\/]state[\\/]/

/** 書き込み先に許す SQLite のパスか。.wrangler/state 配下の .sqlite だけ（本番・staging の誤指定を防ぐ） */
export const assertLocalDbPath = (path: string) => {
  const resolved = resolve(path)
  if (!LOCAL_STATE.test(resolved) || !resolved.endsWith('.sqlite'))
    throw new Error(`--db must be a .sqlite file under .wrangler/state/ (local D1 only): ${path}`)
  return resolved
}

/**
 * ローカル D1 を開く。ファイルが無ければ作らずに止まる（打ち間違いで .wrangler/state に空の DB を作らない）。
 * 読むだけなら readonly。書くときも journal_mode は触らず（dev サーバーが WAL で使っている）、busy_timeout で待つ。
 */
export const openLocalDb = (path: string, writable: boolean) => {
  const resolved = assertLocalDbPath(path)
  if (!existsSync(resolved)) throw new Error(`${resolved}: not found (run bun run migrate)`)
  // シンボリックリンクで .wrangler/state の外を指していても通さない
  assertLocalDbPath(realpathSync(resolved))
  const db = writable
    ? new Database(resolved, { readwrite: true, create: false })
    : new Database(resolved, { readonly: true })
  db.exec('PRAGMA busy_timeout = 10000')
  return db
}

export const TABLES = ['events', 'event_stores', 'event_reference_urls', 'event_conditions'] as const

/** seed が書く列。INSERT 文もこの一覧から作るので、列の確認と実際の書き込みはずれない */
export const WRITTEN_COLUMNS: Record<(typeof TABLES)[number], readonly string[]> = {
  events: [
    'id',
    'category',
    'title',
    'limited_quantity',
    'start_date',
    'end_date',
    'ended_at',
    'is_verified',
    'is_preliminary',
    'group_id',
    'character_id',
    'created_at',
    'updated_at'
  ],
  event_stores: ['id', 'event_id', 'store_key', 'created_at', 'updated_at'],
  event_reference_urls: ['id', 'event_id', 'type', 'url', 'created_at', 'updated_at'],
  event_conditions: ['id', 'event_id', 'type', 'purchase_amount', 'quantity', 'created_at', 'updated_at']
}

export type RowCounts = Record<(typeof TABLES)[number], number>

export const countRows = (db: Database): RowCounts => {
  const count = (table: (typeof TABLES)[number]) => {
    const row = db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()
    if (row === null) throw new Error(`${table}: count failed`)
    return row.n
  }
  return {
    events: count('events'),
    event_stores: count('event_stores'),
    event_reference_urls: count('event_reference_urls'),
    event_conditions: count('event_conditions')
  }
}

export type ColumnCheck = {
  table: string
  /** テーブルの列数。0 ならテーブルが無い */
  columns: number
  written: readonly string[]
  /** 書こうとしているが、テーブルに無い列 */
  absent: readonly string[]
  /** NOT NULL で既定値が無いのに、書かない列（INSERT が失敗する） */
  uncovered: readonly string[]
}

/** PRAGMA table_info で、実際の列と書き込む列が合っているかを確かめる */
export const checkColumns = (db: Database): ColumnCheck[] =>
  TABLES.map((table) => {
    const info = db
      .query<{ name: string; notnull: number; dflt_value: string | null }, []>(`PRAGMA table_info(${table})`)
      .all()
    const written = WRITTEN_COLUMNS[table]
    const names = new Set(info.map((column) => column.name))
    return {
      table,
      columns: info.length,
      written,
      absent: written.filter((name) => !names.has(name)),
      uncovered: info
        .filter((column) => column.notnull === 1 && column.dflt_value === null && !written.includes(column.name))
        .map((column) => column.name)
    }
  })

/** テーブルが無い・書く列が無い・必須の列を書かない、のいずれかなら止まる */
export const assertColumns = (checks: readonly ColumnCheck[]) => {
  const problems = checks.flatMap((check) => [
    ...(check.columns === 0 ? [`${check.table}: table not found (run bun run migrate)`] : []),
    ...check.absent.map((name) => `${check.table}.${name}: column not found`),
    ...check.uncovered.map((name) => `${check.table}.${name}: NOT NULL without default but not written`)
  ])
  if (problems.length > 0) throw new Error(`local D1 schema mismatch:\n  ${problems.join('\n  ')}`)
}

const LocalRowSchema = z.object({ store_key: z.string().nonempty(), start_date: z.string().nonempty() })

export type LocalState = {
  /** 店舗キー|JST の開始日 */
  storeDays: ReadonlySet<string>
  /** 開始日を読めず、照合に使えなかった行 */
  invalid: number
}

/** ローカル D1 にある行。同じ店舗・同じ開始日のイベントを集める（参考 URL の投稿 ID は照合に使わない。select.ts の selectSeedEvents を参照） */
export const readLocalState = (db: Database): LocalState => {
  const rows = db
    .query<unknown, []>(
      'SELECT es.store_key AS store_key, e.start_date AS start_date FROM event_stores es JOIN events e ON e.id = es.event_id'
    )
    .all()
  const keys = rows.flatMap((row) => {
    const parsed = LocalRowSchema.safeParse(row)
    const day = parsed.success ? jstDayOf(parsed.data.start_date) : undefined
    return parsed.success && day !== undefined ? [storeDayKey(parsed.data.store_key, day)] : []
  })
  return { storeDays: new Set(keys), invalid: rows.length - keys.length }
}

export type Cell = string | number | null

export const insertRows = (db: Database, table: (typeof TABLES)[number], rows: readonly Record<string, Cell>[]) => {
  const columns = WRITTEN_COLUMNS[table]
  const statement = db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
  )
  for (const row of rows) {
    statement.run(
      ...columns.map((column) => {
        const value = row[column]
        if (value === undefined) throw new Error(`${table}.${column}: no value`)
        return value
      })
    )
  }
}

/** 書き込む前のバックアップ。VACUUM INTO は読み取りの一貫したスナップショットから新しいファイルを作る */
export const backupDatabase = (db: Database, path: string) => {
  db.query('VACUUM INTO ?').run(path)
}

/** path が root の下にあることを確かめる。レポートとバックアップは .cache の下にしか書かない */
export const assertInside = (root: string, path: string, label: string) => {
  const resolvedRoot = resolve(root)
  const resolved = resolve(path)
  if (!resolved.startsWith(`${resolvedRoot}${sep}`)) throw new Error(`${label} must be under ${resolvedRoot}: ${path}`)
  return resolved
}
