import { resolve } from 'node:path'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { DROP_REASONS } from '@biccame/shared/event-detect/filter'
import { dayjs } from '../../timeline/utils/dayjs'
import { coverageGaps, eventSummaries, excludeStats, filterStages, keywordStats, missingGold } from '../analysis'
import { QUESTION_VERSION } from '../decide'
import { buildEvalSet, runDecisions, scoreModel } from '../evaluate'
import { fetchGoldEvents } from '../gold'
import { createViewerHandler } from '../serve'
import {
  convertArchive,
  convertArchivePages,
  loadViewerApi,
  readArchiveState,
  readMeta,
  readStoreBirthdays,
  writeAtomic,
  writeGold
} from '../store'
import { type CliArgs, loadAnalysisContext, pct } from './args'

// event-detect のうち、データの準備・集計・精度評価・ビューワの配信をするサブコマンド。

export const runPrepareCommand = async ({ values, paths }: CliArgs) => {
  if (!values['skip-posts']) {
    const archive = resolve(values.archive)
    const state = await readArchiveState(archive)
    const pagesDir = resolve(archive, '../pages')
    console.log(`Converting ${values.pages ? pagesDir : archive}`)
    if (!state.complete) console.warn('  archive is incomplete (manifest complete=false); some posts may be missing')
    const progress = (lines: number) => process.stdout.write(`\r  ${lines} records`)
    // 各店舗アカウントの擬人化記念日（JST 0 時）。それより前の投稿は変換の時点で除く
    const birthdays = await readStoreBirthdays(paths.characters)
    const fromPages = values.pages ? await convertArchivePages(pagesDir, paths.posts, progress, birthdays) : undefined
    const result = fromPages ? fromPages : await convertArchive(archive, paths.posts, progress, birthdays)
    process.stdout.write('\n')
    if (fromPages && fromPages.badPages > 0)
      console.warn(
        `  ${fromPages.badPages}/${fromPages.pages} pages could not be read (error responses) and were skipped`
      )
    // manifest の投稿数は投稿 ID の重複を除いた数で、変換側も重複を先に除くので、記念日で除いた分を足せば揃う
    const beforeBirthday = 'before_birthday' in result.skipped ? result.skipped.before_birthday : 0
    if (result.posts + beforeBirthday !== state.archivePosts) {
      // posts.jsonl は取得の最後にしか書き直されないので、取得中は manifest より古い
      const hint = fromPages
        ? ''
        : '; posts.jsonl is rewritten only when a capture finishes (use --pages for the latest pages)'
      console.warn(
        `  converted ${result.posts} posts (+ ${beforeBirthday} before birthday) but manifest reports ${state.archivePosts}${hint}`
      )
    }
    const meta = {
      archive: fromPages ? pagesDir : archive,
      ...state,
      posts: result.posts,
      lines: result.lines,
      skipped: result.skipped,
      ...(fromPages ? { pageFiles: fromPages.pages, badPages: fromPages.badPages } : {})
    }
    await writeAtomic(paths.meta, `${JSON.stringify(meta, null, 2)}\n`)
    console.log(`  posts=${result.posts} skipped=${JSON.stringify(result.skipped)}`)
  }
  if (!values['skip-gold']) {
    console.log(`Fetching verified events from ${values.origin}`)
    const events = await fetchGoldEvents({
      baseUrl: values.origin,
      onProgress: (done, total) => process.stdout.write(`\r  ${done}/${total}`)
    })
    process.stdout.write('\n')
    await writeGold(paths.gold, values.origin, events, dayjs().toISOString())
    console.log(`  events=${events.length}`)
  }
}

export const runReportCommand = async ({ values, paths }: CliArgs) => {
  const [{ posts, gold, analysis }, meta] = await Promise.all([loadAnalysisContext(paths), readMeta(paths.meta)])
  const stages = filterStages(analysis)
  const range = { from: Date.parse(meta.from), until: Date.parse(meta.until) }
  const missing = missingGold(analysis, range)
  const dropped = analysis.rows.filter((row) => row.gold.length > 0 && row.reason !== undefined)
  const gaps = coverageGaps(analysis)
  const events = eventSummaries(analysis)
  if (values.json) {
    console.log(JSON.stringify({ stages, missing, dropped: dropped.map((row) => row.post.id), gaps: gaps.length }))
    return
  }
  const total = stages[0].gold
  console.log(`posts=${posts.length} events=${gold.events.length} gold posts in archive=${total}`)
  console.log(`archive range ${meta.from} .. ${meta.until} complete=${meta.complete} pages=${meta.pages}\n`)
  console.log('stage'.padEnd(36), 'posts'.padStart(8), 'gold'.padStart(6), 'recall'.padStart(8), ' ann  sta  end')
  for (const stage of stages) {
    const t = stage.goldByType
    console.log(
      stage.label.padEnd(30),
      String(stage.posts).padStart(8),
      String(stage.gold).padStart(6),
      pct(stage.gold, total).padStart(8),
      String(t.announce).padStart(4),
      String(t.start).padStart(4),
      String(t.end).padStart(4)
    )
  }
  console.log('\nDropped gold posts by reason:')
  for (const reason of DROP_REASONS) {
    const rows = dropped.filter((row) => row.reason === reason)
    if (rows.length === 0) continue
    console.log(`  ${reason}: ${rows.length}`)
    for (const row of rows)
      console.log(
        `    ${row.post.createdAt.slice(0, 10)} @${row.post.screenName} ${row.post.text.replace(/\s+/g, ' ').slice(0, 70)}`
      )
  }
  const inRange = missing.filter((entry) => entry.inRange)
  console.log(`\nGold posts not in archive: ${missing.length} (in archive range: ${inRange.length})`)
  for (const entry of inRange) console.log(`  ${entry.id} @${entry.refs[0].screenName}`)
  console.log(
    `\nCoverage gaps (strong posts with no D1 event in window): ${gaps.reduce((n, g) => n + g.posts.length, 0)} posts / ${gaps.length} accounts`
  )
  for (const gap of gaps.slice(0, 15)) console.log(`  @${gap.account} [${gap.stores.join(',')}] ${gap.posts.length}`)
  const endCandidates = events.filter((event) => event.endCandidate)
  console.log(`\nEvents without end reference/endedAt but with end-keyword posts in window: ${endCandidates.length}`)
  const excludes = excludeStats(analysis).sort((a, b) => b.posts - a.posts)
  console.log('\nExclude words (posts dropped if alone / rescued gold / dropped gold):')
  for (const stat of excludes.slice(0, 20))
    console.log(
      `  ${stat.keyword.padEnd(12)} posts=${stat.posts} only=${stat.onlyPosts} gold=${stat.gold} rescuedGold=${stat.rescuedGold} droppedGold=${stat.droppedGold}`
    )
  const stats = keywordStats(analysis)
    .filter((stat) => stat.onlyGold > 0 || stat.onlyPosts > 300)
    .sort((a, b) => b.onlyGold - a.onlyGold)
  console.log('\nKeywords that alone carry gold posts (onlyGold) or many posts (onlyPosts):')
  for (const stat of stats)
    console.log(
      `  ${stat.keyword.padEnd(12)} posts=${stat.posts} gold=${stat.gold} onlyPosts=${stat.onlyPosts} onlyGold=${stat.onlyGold}`
    )
}

export const runEvalCommand = async ({ values, paths, dir }: CliArgs) => {
  const { accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  const models = values.models.split(',').map((model) => {
    const parsed = ClefModelSchema.safeParse(model.trim())
    if (!parsed.success) throw new Error(`unknown model: ${model}`)
    return parsed.data
  })
  const all = buildEvalSet(analysis, {
    passed: Number(values.negatives),
    dropped: Number(values.dropped),
    seed: 20261008
  })
  const samples = values.limit === undefined ? all : all.slice(0, Number(values.limit))
  console.log(
    `samples=${samples.length} (gold=${samples.filter((s) => s.kind === 'gold').length}, negative_passed=${samples.filter((s) => s.kind === 'negative_passed').length}, negative_dropped=${samples.filter((s) => s.kind === 'negative_dropped').length}) models=${models.join(',')}`
  )
  const decisions = await runDecisions({
    samples,
    models,
    analysis,
    accounts,
    storeNames,
    endpoint: values.endpoint,
    cacheDir: resolve(dir, 'clef', QUESTION_VERSION),
    concurrency: Number(values.concurrency === undefined ? '4' : values.concurrency),
    onProgress: (done, total, model) => process.stdout.write(`\r  ${model} ${done}/${total}`)
  })
  process.stdout.write('\n')
  const reports = models.map((model) => scoreModel(model, decisions, analysis))
  await writeAtomic(
    resolve(dir, `eval-${QUESTION_VERSION}.json`),
    `${JSON.stringify({ evaluatedAt: dayjs().toISOString(), version: QUESTION_VERSION, reports }, null, 2)}\n`
  )
  const rate = (t: { correct: number; total: number }) =>
    `${pct(t.correct, t.total).padStart(6)} (${t.correct}/${t.total})`
  const line = (label: string, pick: (r: (typeof reports)[number]) => string) =>
    console.log(label.padEnd(28), ...reports.map((r) => pick(r).padEnd(26)))
  line('', (r) => r.model)
  line('calls', (r) => String(r.calls))
  line('input tokens', (r) => String(r.inputTokens))
  line('latency p50 / p95 (ms)', (r) => `${r.latency.p50} / ${r.latency.p95}`)
  line('is_event 正解の再現率', (r) => rate(r.isEvent.goldRecall))
  line('is_event 通過・正解なしで陽性', (r) => rate(r.isEvent.negativePassedRate))
  line('is_event キーワード落ちで陽性', (r) => rate(r.isEvent.negativeDroppedRate))
  line('ステータス', (r) => rate(r.status))
  line('種別', (r) => rate(r.category))
  line('店舗', (r) => rate(r.store))
  for (const [label, key] of [
    ['開始日', 'startDate'],
    ['終了日', 'endDate'],
    ['配布数', 'quantity']
  ] as const) {
    line(`${label}: 本文に正解あり`, (r) => rate(r[key].inText))
    line(`${label}: 本文に無い→none`, (r) => `${rate(r[key].notInText)} 候補0件${r[key].noCandidates}`)
  }
  line('終了したイベント', (r) => `${rate(r.endedEvent)} 候補なし${r.endedEvent.noCandidate}`)
  for (const r of reports)
    console.log(`\n[${r.model}] status confusion (gold → predicted):`, JSON.stringify(r.status.confusion))
}

// 親が子に渡す印。この変数がある起動は子なので、二度と子を起動しない。
// import.meta.hot では判定できない（bun --hot の配下でもこのエントリは HTML ではないため undefined のまま）。
// 判定に使うと子がさらに子を起動し続けて増殖したので、必ず環境変数で見分ける。
const HOT_CHILD_ENV = 'EVENT_DETECT_HOT'

/**
 * bun --hot で serve を動かし直す親。bun run event-detect serve はここで子（bun --hot）を 1 回だけ起動して待つので、
 * 呼び出し方を変えずにソースの書き換えが反映される。
 */
const serveHot = async () => {
  const child = Bun.spawn([process.execPath, '--hot', ...process.argv.slice(1)], {
    stdio: ['inherit', 'inherit', 'inherit'],
    env: { ...process.env, [HOT_CHILD_ENV]: '1' }
  })
  // Ctrl-C は端末が子にも届ける。kill で親だけが止まったときに子が残らないよう転送する
  for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal))
  process.exit(await child.exited)
}

export const runServeCommand = async ({ values, paths, dir }: CliArgs) => {
  const port = Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be an integer in 1..65535')
  // 印が無いときだけ親として子を起動する。印がある（= 子）なら何があっても起動せず、下で待ち受けるだけ
  if (!(HOT_CHILD_ENV in process.env)) return serveHot()
  // 外部に公開しない（127.0.0.1 のみ）。ラベルの書き戻しは loadViewerApi が dir/labels.json に行う。
  // 再読み込みでは同じポートの待ち受けにハンドラだけが差し替わる。読み込み済みのデータは捨て、次のリクエストで読み直す。
  // prepare がデータを書き換えたときも、ハンドラが次のリクエストで気づいて読み直す
  Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch: createViewerHandler({
      dir,
      loadApi: () => loadViewerApi({ dir, charactersPath: paths.characters, now: () => dayjs().toISOString() }),
      onReload: () => console.log(`${dayjs().format('HH:mm:ss')} data changed, reloading ${dir}`)
    })
  })
  console.log(`listening on http://127.0.0.1:${port} (data: ${dir})`)
}
