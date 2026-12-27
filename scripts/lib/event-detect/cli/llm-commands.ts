import { resolve } from 'node:path'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { dayjs } from '../../timeline/utils/dayjs'
import type { PostRow } from '../analysis'
import {
  CLEF_PRICE_PER_MILLION,
  clefCost,
  probabilityHistogram,
  readRepresentativePosts,
  resolveTargets,
  runClefEvents
} from '../clef-run'
import { QUESTION_VERSION } from '../decide'
import { buildTimelines, LINK_VERSION, runEmulation } from '../emulate'
import { scoreEmulation } from '../emulate-score'
import { EXTRACT_VERSION, extractInput, extractKey, extractTargets, readExtraction, runExtract } from '../extract'
import { gapRows, resolveGapEvents, writeGapEvents } from '../gap-events'
import { type CallStats, endpointFromEnv, JUDGE_MODEL, judgeTargets, runJudge } from '../judge'
import {
  assertDay,
  DEFAULT_SEED_SINCE,
  DEFAULT_TITLE_CONCURRENCY,
  describeSeed,
  runSeed,
  type SeedRunOptions
} from '../seed'
import { describeFix, runFix } from '../seed-fix'
import type { TitleProgress, TitleTarget } from '../seed-title'
import { writeAtomic } from '../store'
import {
  buildVerifyOptions,
  type CliArgs,
  formatProgressRate,
  loadAnalysisContext,
  parseTimeRange,
  pct,
  positiveInteger
} from './args'

// event-detect のうち、LLM・Clef の判定を使うサブコマンド（判定・抽出・エミュレート・登録漏れ・seed）。

/** Claude Haiku 5.5 の料金の見積もり（USD）。入力 $0.10・出力 $0.50（100 万トークンあたり） */
const llmCost = (inputTokens: number, outputTokens: number) => (inputTokens * 0.1 + outputTokens * 0.5) / 1e6

type TargetProgress = {
  done: number
  total: number
  cached: number
  failed: number
  stats: CallStats
  inputTokens: number
  outputTokens: number
}

/** judge・extract の進み具合を 100 件ごとと最後に出す */
const logTargetProgress = (started: number) => (progress: TargetProgress) => {
  if (progress.done % 100 !== 0 && progress.done !== progress.total) return
  console.log(
    `${dayjs().format('HH:mm:ss')} ${progress.done}/${progress.total} cached=${progress.cached} failed=${progress.failed} 429=${progress.stats.rateLimited} 5xx=${progress.stats.serverErrors} invalid=${progress.stats.invalid} ${formatProgressRate(progress, started)} tokens=${progress.inputTokens}/${progress.outputTokens}`
  )
}

const logTargetError = (target: { row: PostRow }, error: unknown) =>
  console.error(`failed ${target.row.post.id}: ${String(error).slice(0, 200)}`)

export const runJudgeCommand = async ({ values, paths, dir }: CliArgs) => {
  const { accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  const { since, before } = parseTimeRange(values)
  const rows = analysis.rows.filter((row) => row.reason === undefined && since <= row.time && row.time < before)
  const all = judgeTargets(rows, analysis, accounts, storeNames)
  const targets = values.limit === undefined ? all : all.slice(0, Number(values.limit))
  const cacheDir = resolve(dir, 'judge', JUDGE_MODEL, QUESTION_VERSION)
  const concurrency = Number(values.concurrency === undefined ? '16' : values.concurrency)
  console.log(
    `posts=${rows.length} targets=${targets.length} (of ${all.length}) concurrency=${concurrency} cache=${cacheDir}`
  )
  const started = performance.now()
  const result = await runJudge({
    targets,
    cacheDir,
    concurrency,
    endpoint: endpointFromEnv(),
    onProgress: logTargetProgress(started),
    onError: logTargetError
  })
  const cost = llmCost(result.inputTokens, result.outputTokens)
  console.log(
    `done ${result.done}/${result.total} cached=${result.cached} failed=${result.failed} tokens in=${result.inputTokens} out=${result.outputTokens} est=$${cost.toFixed(2)} (input $0.10 / output $0.50 per 1M)`
  )
}

export const runExtractCommand = async ({ values, paths, dir }: CliArgs) => {
  const { accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  const { since, before } = parseTimeRange(values)
  const rows = analysis.rows.filter((row) => row.reason === undefined && since <= row.time && row.time < before)
  const all = extractTargets(rows, accounts, storeNames)
  const targets = values.limit === undefined ? all : all.slice(0, Number(values.limit))
  const cacheDir = resolve(dir, 'extract', JUDGE_MODEL, EXTRACT_VERSION)
  const concurrency = Number(values.concurrency === undefined ? '16' : values.concurrency)
  console.log(
    `posts=${rows.length} targets=${targets.length} (of ${all.length}) concurrency=${concurrency} cache=${cacheDir}`
  )
  const started = performance.now()
  const result = await runExtract({
    targets,
    cacheDir,
    concurrency,
    endpoint: endpointFromEnv(),
    countEndpoint: values.endpoint,
    onProgress: logTargetProgress(started),
    onError: logTargetError
  })
  const cost = llmCost(result.inputTokens, result.outputTokens)
  console.log(
    `done ${result.done}/${result.total} cached=${result.cached} failed=${result.failed} tokens in=${result.inputTokens} out=${result.outputTokens} est=$${cost.toFixed(2)}`
  )
}

export const runEmulateCommand = async (args: CliArgs) => {
  const { values, paths, dir } = args
  const { gold, accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  // emulate は --since / --before の形を検査しない（読めない値なら対象の投稿が 0 件になる）
  const { since, before } = parseTimeRange(values, false)
  const rows = analysis.rows.filter((row) => row.reason === undefined && since <= row.time && row.time < before)
  const extractDir = resolve(dir, 'extract', JUDGE_MODEL, EXTRACT_VERSION)
  const items: Parameters<typeof buildTimelines>[0][number][] = []
  const missing = { count: 0 }
  for (const row of rows) {
    const input = extractInput(row.post, accounts, storeNames)
    const extraction = await readExtraction(extractDir, extractKey(input))
    if (extraction) items.push({ row, extraction, state: input.state })
    else missing.count += 1
  }
  const timelines = buildTimelines(items, accounts)
  const mentions = [...timelines.values()].reduce((sum, list) => sum + list.length, 0)
  console.log(
    `posts=${rows.length} extracted=${items.length} missing=${missing.count} stores=${timelines.size} mentions=${mentions}`
  )
  const started = performance.now()
  const { verify, model: verifyModel, threshold } = await buildVerifyOptions(args)
  // 比較の実行どうしが出力を上書きしないよう、再確認の設定をファイル名に入れる
  const tag = verifyModel ? `-${verifyModel}-${threshold}` : ''
  const { events, progress } = await runEmulation({
    timelines,
    endpoint: endpointFromEnv(),
    cacheDir: resolve(dir, 'emulate', JUDGE_MODEL, LINK_VERSION),
    concurrency: Number(values.concurrency === undefined ? '32' : values.concurrency),
    ...(verify ? { verify } : {}),
    onProgress: (p) => {
      if (p.mentionsDone % 200 !== 0 && p.mentionsDone !== p.mentions) return
      const elapsed = (performance.now() - started) / 1000
      console.log(
        `${dayjs().format('HH:mm:ss')} ${p.mentionsDone}/${p.mentions} stores ${p.storesDone}/${p.stores} calls=${p.calls} cached=${p.cachedCalls} created=${p.created} linked=${p.linked} ignored=${p.ignored} failed=${p.failed} verified=${p.verified} merged=${p.merged} verifyFailed=${p.verifyFailed} 429=${p.stats.rateLimited} elapsed=${Math.round(elapsed)}s`
      )
    },
    onError: (mention, error) =>
      console.error(`failed ${mention.store} ${mention.row.post.id}: ${String(error).slice(0, 200)}`)
  })
  await writeAtomic(resolve(dir, `emulated-${LINK_VERSION}${tag}.json`), `${JSON.stringify(events, null, 1)}\n`)
  const cost = llmCost(progress.inputTokens, progress.outputTokens)
  console.log(
    `events=${events.length} calls=${progress.calls} (cached ${progress.cachedCalls}) failed=${progress.failed} verified=${progress.verified} merged=${progress.merged} verifyFailed=${progress.verifyFailed} est=$${cost.toFixed(2)}`
  )
  const from = values['eval-from'] ? Date.parse(values['eval-from']) : Number.NaN
  const until = values['eval-until'] ? Date.parse(values['eval-until']) : Number.NaN
  if (Number.isNaN(from) || Number.isNaN(until)) return
  const score = scoreEmulation({
    events,
    gold: gold.events,
    analysis,
    from,
    until,
    stores: new Set(accounts.map((account) => account.storeId))
  })
  const rate = (part: number, whole: number) => `${pct(part, whole)} (${part}/${whole})`
  console.log(`\nD1 との突き合わせ（${values['eval-from']} 〜 ${values['eval-until']}）`)
  console.log(`  D1 のイベント（店舗ごと）を作れた        ${rate(score.matched, score.gold)}`)
  console.log(`  作ったイベントのうち D1 に対応あり      ${rate(score.matched, score.emulated)}`)
  console.log(`  同じイベントの作りすぎ                 ${score.duplicates}`)
  console.log(`  D1 に無いイベント                      ${score.extra}`)
  console.log(`  種別のまとまり（名刺/アクキー/他）一致  ${rate(score.categoryAgree, score.matched)}`)
  console.log(`  開始日が一致（開始日が取れたもの）      ${rate(score.startExact, score.startKnown)}`)
  console.log(`  終了を検出（D1 に実終了日時あり）       ${rate(score.ended.detected, score.ended.gold)}`)
  console.log(`  終了日が ±3 日以内                     ${rate(score.ended.within3Days, score.ended.gold)}`)
  console.log(
    `  参考 URL の投稿が同じイベントに入った   ${rate(score.postLinks.inMatchedEvent, score.postLinks.total)}`
  )
  await writeAtomic(
    resolve(dir, `emulated-${LINK_VERSION}${tag}-score.json`),
    `${JSON.stringify(
      {
        ...score,
        unmatchedGold: score.unmatchedGold.map((pair) => ({
          uuid: pair.event.uuid,
          title: pair.event.title,
          store: pair.store,
          startDate: pair.event.startDate
        }))
      },
      null,
      1
    )}\n`
  )
}

export const runGapsCommand = async (args: CliArgs) => {
  const { values, paths, dir } = args
  const { accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  const rows = gapRows(analysis)
  console.log(`登録漏れ投稿 ${rows.length} 件`)
  const { verify, model, threshold } = await buildVerifyOptions(args)
  const started = performance.now()
  const result = await resolveGapEvents({
    rows,
    accounts,
    storeNames,
    endpoint: endpointFromEnv(),
    extractDir: resolve(dir, 'extract', JUDGE_MODEL, EXTRACT_VERSION),
    emulateDir: resolve(dir, 'emulate', JUDGE_MODEL, LINK_VERSION),
    extractConcurrency: Number(values.concurrency === undefined ? '16' : values.concurrency),
    emulateConcurrency: Number(values.concurrency === undefined ? '32' : values.concurrency),
    ...(verify ? { verify } : {}),
    onExtractProgress: (p) => {
      if (p.done % 50 !== 0 && p.done !== p.total) return
      console.log(
        `${dayjs().format('HH:mm:ss')} extract ${p.done}/${p.total} cached=${p.cached} failed=${p.failed} 429=${p.stats.rateLimited} 5xx=${p.stats.serverErrors} invalid=${p.stats.invalid}`
      )
    },
    onEmulateProgress: (p) => {
      if (p.mentionsDone % 50 !== 0 && p.mentionsDone !== p.mentions) return
      console.log(
        `${dayjs().format('HH:mm:ss')} link ${p.mentionsDone}/${p.mentions} stores ${p.storesDone}/${p.stores} calls=${p.calls} cached=${p.cachedCalls} created=${p.created} linked=${p.linked} ignored=${p.ignored} failed=${p.failed} verified=${p.verified} merged=${p.merged} elapsed=${Math.round((performance.now() - started) / 1000)}s`
      )
    },
    onExtractError: (row, error) => console.error(`extract failed ${row.post.id}: ${String(error).slice(0, 200)}`),
    onEmulateError: (mention, error) =>
      console.error(`failed ${mention.store} ${mention.row.post.id}: ${String(error).slice(0, 200)}`)
  })
  await writeGapEvents(resolve(dir, 'gap-events.json'), {
    generatedAt: dayjs().toISOString(),
    verify: model ? { model, threshold } : null,
    processed: result.processed,
    events: result.events
  })
  const { extract, emulate: progress } = result
  const tokens = {
    input: (extract ? extract.inputTokens : 0) + progress.inputTokens,
    output: (extract ? extract.outputTokens : 0) + progress.outputTokens
  }
  const cost = llmCost(tokens.input, tokens.output)
  console.log(
    `登録漏れ投稿 ${rows.length} 件 → イベント ${result.events.length} 件、イベントでないと判定 ${result.ignored} 件、未処理 ${rows.length - result.processed.length} 件（抽出できず ${result.unextracted} / 照合に失敗 ${progress.failed}）`
  )
  console.log(
    `calls=${progress.calls} (cached ${progress.cachedCalls}) verified=${progress.verified} merged=${progress.merged} verifyFailed=${progress.verifyFailed} tokens in=${tokens.input} out=${tokens.output} est=$${cost.toFixed(2)}`
  )
}

export const runClefCommand = async ({ values, paths, dir }: CliArgs) => {
  const parsedModel = ClefModelSchema.safeParse(values.model)
  if (!parsedModel.success) throw new Error(`unknown --model: ${values.model} (clef or clef-flash)`)
  const model = parsedModel.data
  const concurrency = positiveInteger('--concurrency', values.concurrency, 8)
  const limit = positiveInteger('--limit', values.limit, Number.POSITIVE_INFINITY)
  const { since, before } = parseTimeRange(values)
  const { accounts, storeNames, analysis } = await loadAnalysisContext(paths)
  const representatives = await readRepresentativePosts(dir)
  const inRange = representatives.targets.filter((target) => since <= target.time && target.time < before)
  // 分析に無い投稿を外してから件数を絞る（試運転の --limit が実際に呼ぶ件数になる）
  const { rows, skipped } = resolveTargets(inRange, analysis)
  const targets = rows.slice(0, limit).map((item) => item.target)
  const cacheDir = resolve(dir, 'clef', QUESTION_VERSION)
  const limited = targets.length < rows.length ? ` of ${rows.length}` : ''
  console.log(
    `events=${representatives.events} posts=${inRange.length} targets=${targets.length}${limited} (skipped=${skipped}) model=${model} concurrency=${concurrency} cache=${cacheDir}`
  )
  const started = performance.now()
  const result = await runClefEvents({
    targets,
    model,
    analysis,
    accounts,
    storeNames,
    concurrency,
    endpoint: values.endpoint,
    cacheDir,
    onProgress: (progress) => {
      if (progress.done % 100 !== 0 && progress.done !== progress.total) return
      console.log(
        `${dayjs().format('HH:mm:ss')} ${progress.done}/${progress.total} cached=${progress.cached} failed=${progress.failed} tokens=${progress.inputTokens} est=$${clefCost(model, progress.inputTokens).toFixed(2)} ${formatProgressRate(progress, started)}`
      )
    },
    onError: (target, error) => console.error(`failed ${target.postId}: ${String(error).slice(0, 200)}`)
  })
  console.log(
    `done ${result.done}/${result.total} cached=${result.cached} failed=${result.failed} tokens in=${result.inputTokens} est=$${clefCost(model, result.inputTokens).toFixed(2)} (input $${CLEF_PRICE_PER_MILLION[model]} per 1M)`
  )
  // 保存済みから読んだ分も含め、判定できた全対象の is_event の確率
  const histogram = probabilityHistogram(result.probabilities.values())
  const peak = Math.max(1, ...histogram)
  console.log(`\nis_event probability (n=${result.probabilities.size}):`)
  for (const [index, count] of histogram.entries())
    console.log(
      `  ${(index / 10).toFixed(1)}-${((index + 1) / 10).toFixed(1)} ${String(count).padStart(5)} ${'#'.repeat(Math.round((count / peak) * 40))}`
    )
  // 失敗した投稿があれば異常終了にする（出力を取りこぼさないよう process.exit は使わない）
  if (result.failed > 0) process.exitCode = 1
}

/** seed --fix: 自動作成分の参考 URL・終了日・配布数を今の規則で直す。--apply のときだけ書く */
const seedFix = async ({ values, paths, dir, root }: CliArgs) => {
  const fromReports = values['from-report']
  const options = {
    dir,
    cacheRoot: resolve(root, '.cache'),
    dbPath: resolve(values.db),
    charactersPath: paths.characters,
    // 書くのは --apply のときだけ。--dry-run と両方なら dry-run
    apply: values.apply && !values['dry-run'],
    reports:
      fromReports === undefined || fromReports.length === 0
        ? [resolve(dir, 'seed-report-applied.json'), resolve(dir, 'seed-report-applied-allyears.json')]
        : fromReports.map((path) => resolve(path)),
    reportPath: resolve(values.report === undefined ? resolve(dir, 'seed-fix-report.json') : values.report),
    ...(values['acsta-sql'] === undefined ? {} : { acstaSqlPath: resolve(values['acsta-sql']) }),
    now: dayjs().toISOString()
  }
  const run = await runFix(options)
  console.log(describeFix(options, run).join('\n'))
}

export const runSeedCommand = async (args: CliArgs) => {
  const { values, paths, dir, root } = args
  if (values.fix) return seedFix(args)
  const threshold = Number(values['clef-threshold'])
  if (!(threshold >= 0 && threshold <= 1))
    throw new Error(`--clef-threshold must be a number in 0..1: ${values['clef-threshold']}`)
  const limit = values.limit === undefined ? undefined : positiveInteger('--limit', values.limit, 1)
  // 既定は 2023-01-01 以降。--all-years は既定の下限だけを外す（明示した --since / --before はそのまま効く）
  const since =
    values.since === undefined
      ? values['all-years']
        ? undefined
        : DEFAULT_SEED_SINCE
      : assertDay('--since', values.since)
  const before = values.before === undefined ? undefined : assertDay('--before', values.before)
  const titles = values.titles
  if (titles !== 'llm' && titles !== 'rule') throw new Error(`--titles must be llm or rule: ${values.titles}`)
  const options: SeedRunOptions = {
    dir,
    cacheRoot: resolve(root, '.cache'),
    charactersPath: paths.characters,
    dbPath: resolve(values.db),
    // 書くのは --apply のときだけ。--dry-run と両方なら dry-run
    apply: values.apply && !values['dry-run'],
    threshold,
    ...(since === undefined ? {} : { since }),
    ...(before === undefined ? {} : { before }),
    force: values.force,
    ...(limit === undefined ? {} : { limit }),
    reportPath: resolve(values.report === undefined ? resolve(dir, 'seed-report.json') : values.report),
    now: dayjs().toISOString(),
    titles,
    concurrency: positiveInteger('--concurrency', values.concurrency, DEFAULT_TITLE_CONCURRENCY),
    onTitleProgress: (progress: TitleProgress) => {
      if (progress.done % 25 !== 0 && progress.done !== progress.total) return
      console.log(
        `${dayjs().format('HH:mm:ss')} title ${progress.done}/${progress.total} cached=${progress.cached} called=${progress.called} failed=${progress.failed} 429=${progress.stats.rateLimited} 5xx=${progress.stats.serverErrors} invalid=${progress.stats.invalid} tokens=${progress.inputTokens}/${progress.outputTokens}`
      )
    },
    onTitleError: (target: TitleTarget, error: unknown) =>
      console.error(`title failed ${target.key}: ${String(error).slice(0, 200)}`)
  }
  const run = await runSeed(options)
  console.log(describeSeed(options, run).join('\n'))
}
