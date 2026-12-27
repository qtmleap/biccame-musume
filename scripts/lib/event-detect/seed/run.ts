import { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { toD1DateTime } from '@biccame/shared/domain/d1-datetime'
import { endpointFromEnv, JUDGE_MODEL } from '../judge'
import { runTitles, TITLE_VERSION, type TitleTarget, titleExamples, titleSystem } from '../seed-title'
import { readGold, readJudgements, readStoreNames, writeAtomic } from '../store'
import { compactStamp, storeDayKey } from './dates'
import {
  assertColumns,
  assertInside,
  backupDatabase,
  checkColumns,
  countRows,
  insertRows,
  openLocalDb,
  type RowCounts,
  readLocalState,
  TABLES
} from './db'
import { APP_UNSUPPORTED_STORES, readSeedEvents, readStoreMarks, sharedPostScan } from './input'
import { DEFAULT_TITLE_CONCURRENCY, type SeedRun, type SeedRunOptions, seedReport } from './report'
import { selectSeedEvents } from './select'
import type { SeedPlan } from './select-types'
import { isExampleTitle } from './title-adoption'
import { seedNameTerms } from './title-rules'

// seed の実行: 材料を読んで作るイベントを決め、--apply のときだけローカル D1 に書く。

/** 配布条件は本文を読まずに決める最小限: 配布数があれば先着、無ければ誰でも。購入条件は金額が分からないので作らない */
const conditionOf = (plan: SeedPlan) =>
  plan.limitedQuantity === null
    ? { type: 'everyone', quantity: null }
    : { type: 'first_come', quantity: plan.limitedQuantity }

export type SeedWriteOptions = {
  /** INSERT 時刻（ISO）。created_at / updated_at に Prisma の形式（+00:00）で入れる */
  now: string
  /** --force: ローカル D1 の既存行との照合を省く */
  force: boolean
  newId?: () => string
}

/**
 * 作るイベントを 1 つのトランザクションで INSERT する（events → event_stores → event_reference_urls → event_conditions）。
 * 書く直前に同じ店舗・開始日のイベントがローカル D1 に増えていた場合（--force を除く）と、書いた後の件数が合わない場合は、
 * ロールバックして止まる。
 * is_verified は false（自動生成のイベントを、人が検証した D1 の行と区別する）。group_id / character_id は null。
 */
export const applySeed = (db: Database, plans: readonly SeedPlan[], options: SeedWriteOptions) => {
  const newId = options.newId === undefined ? randomUUID : options.newId
  const write = db.transaction(() => {
    const before = countRows(db)
    if (!options.force) {
      const local = readLocalState(db)
      const clash = plans.find((plan) => local.storeDays.has(storeDayKey(plan.store, plan.startDay)))
      if (clash) throw new Error(`already in local D1: ${clash.store} ${clash.startDay} ${clash.title}`)
    }
    // DateTime 列はアプリ（Prisma の D1 アダプタ）と同じ +00:00 の形式で書く。計画やレポートの値は Z 付きのまま
    const stamp = toD1DateTime(options.now)
    const stamps = { created_at: stamp, updated_at: stamp }
    const events = plans.map((plan) => ({ plan, id: newId() }))
    insertRows(
      db,
      'events',
      events.map(({ plan, id }) => ({
        id,
        category: plan.category,
        title: plan.title,
        limited_quantity: plan.limitedQuantity,
        start_date: toD1DateTime(plan.startDate),
        end_date: plan.endDate === null ? null : toD1DateTime(plan.endDate),
        ended_at: plan.endedAt === null ? null : toD1DateTime(plan.endedAt),
        is_verified: 0,
        is_preliminary: plan.isPreliminary ? 1 : 0,
        group_id: null,
        character_id: null,
        ...stamps
      }))
    )
    insertRows(
      db,
      'event_stores',
      events.map(({ plan, id }) => ({ id: newId(), event_id: id, store_key: plan.store, ...stamps }))
    )
    insertRows(
      db,
      'event_reference_urls',
      events.flatMap(({ plan, id }) =>
        plan.references.map((reference) => ({
          id: newId(),
          event_id: id,
          type: reference.type,
          url: reference.url,
          ...stamps
        }))
      )
    )
    insertRows(
      db,
      'event_conditions',
      events.map(({ plan, id }) => {
        const condition = conditionOf(plan)
        return {
          id: newId(),
          event_id: id,
          type: condition.type,
          purchase_amount: null,
          quantity: condition.quantity,
          ...stamps
        }
      })
    )
    const after = countRows(db)
    const expected: RowCounts = {
      events: before.events + plans.length,
      event_stores: before.event_stores + plans.length,
      event_reference_urls: before.event_reference_urls + plans.reduce((sum, plan) => sum + plan.references.length, 0),
      event_conditions: before.event_conditions + plans.length
    }
    for (const table of TABLES)
      if (after[table] !== expected[table])
        throw new Error(`${table}: expected ${expected[table]} rows after insert but found ${after[table]}`)
    return { before, after }
  })
  // 書く側の待ち合わせは IMMEDIATE で先に書き込みロックを取る（途中で他の接続に割り込まれて失敗しない）
  return write.immediate()
}

/**
 * 材料（emulate の結果・Clef の判定・D1 の正解データ・ローカル D1）を読み、作るイベントを決めて、レポートを書く。
 * apply のときだけ、バックアップを取ってからローカル D1 に書く。apply でなければ DB は readonly で開く。
 */
export const runSeed = async (options: SeedRunOptions): Promise<SeedRun> => {
  const reportPath = assertInside(options.cacheRoot, options.reportPath, '--report')
  // 命名の endpoint は先に確かめる（環境変数が無いのに、材料を読んだ後で止まらない）
  const endpoint =
    options.titles === 'llm' ? (options.endpoint === undefined ? endpointFromEnv() : options.endpoint) : undefined
  const db = openLocalDb(options.dbPath, options.apply)
  try {
    const checks = checkColumns(db)
    assertColumns(checks)
    const [events, judgements, gold, storeNames, { storeKeys, nonBiccameStores }] = await Promise.all([
      readSeedEvents(options.dir),
      readJudgements(options.dir),
      readGold(resolve(options.dir, 'gold.json')),
      readStoreNames(options.charactersPath),
      readStoreMarks(options.charactersPath)
    ])
    const local = options.force ? undefined : readLocalState(db)
    const names = seedNameTerms(storeNames)
    const scan = sharedPostScan(resolve(options.dir, 'posts.jsonl'))
    const naming =
      endpoint === undefined
        ? undefined
        : {
            // 手本は D1 の正解データから作る。規則に反する古い登録（括弧・キャラ名つき）は載せない
            system: titleSystem(titleExamples(gold.events, (title) => isExampleTitle(title, names))),
            lookupBodies: async (ids: ReadonlySet<string>) =>
              new Map(
                [...(await scan(ids)).values()].flatMap(({ id, text }) =>
                  text === undefined ? [] : [[id, text] as const]
                )
              ),
            run: (targets: readonly TitleTarget[]) =>
              runTitles({
                targets,
                cacheDir: resolve(options.dir, 'seed-title', JUDGE_MODEL, TITLE_VERSION),
                concurrency: options.concurrency === undefined ? DEFAULT_TITLE_CONCURRENCY : options.concurrency,
                endpoint,
                ...(options.onTitleProgress ? { onProgress: options.onTitleProgress } : {}),
                ...(options.onTitleError ? { onError: options.onTitleError } : {})
              })
          }
    const selection = await selectSeedEvents({
      events,
      clef: judgements.clef,
      threshold: options.threshold,
      ...(options.since === undefined ? {} : { since: options.since }),
      ...(options.before === undefined ? {} : { before: options.before }),
      gold: gold.events,
      d1Titles: gold.events,
      ...(local ? { local } : {}),
      storeKeys,
      nonBiccameStores,
      unsupportedStores: new Set(APP_UNSUPPORTED_STORES),
      names,
      storeNames,
      lookupScreenNames: async (ids) =>
        new Map([...(await scan(ids))].map(([id, post]) => [id, post.screenName] as const)),
      lookupKinds: async (ids) => new Map([...(await scan(ids))].map(([id, post]) => [id, post.kind] as const)),
      ...(naming ? { naming } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      now: options.now
    })
    const counts = countRows(db)
    const run: SeedRun = {
      selection,
      checks,
      local,
      counts,
      clef: { judged: judgements.clef.size, invalid: judgements.invalid },
      gold: gold.events.length,
      reportPath
    }
    await writeAtomic(reportPath, `${JSON.stringify(seedReport(options, run), null, 2)}\n`)
    // 書き込みは INSERT のみで後から題を直せない。呼び出しに失敗した命名があるまま書かない（保存済みは呼び直さないので、再実行で失敗分だけ呼ぶ）
    if (options.apply && selection.naming && selection.naming.failed > 0)
      throw new Error(
        `naming failed for ${selection.naming.failed} request(s); nothing was written. Re-run to retry only the failed ones (report: ${reportPath})`
      )
    if (!options.apply || selection.plans.length === 0) return run
    const backupPath = assertInside(
      options.cacheRoot,
      resolve(options.dir, `seed-backup-${compactStamp(options.now)}.sqlite`),
      'backup'
    )
    await mkdir(dirname(backupPath), { recursive: true })
    backupDatabase(db, backupPath)
    const backup = new Database(backupPath, { readonly: true })
    const backedUp = countRows(backup)
    backup.close()
    for (const table of TABLES)
      if (backedUp[table] !== counts[table])
        throw new Error(`backup ${table}: ${backedUp[table]} rows, expected ${counts[table]}`)
    const { before, after } = applySeed(db, selection.plans, { now: options.now, force: options.force })
    return { ...run, applied: { backupPath, before, after } }
  } finally {
    db.close()
  }
}
