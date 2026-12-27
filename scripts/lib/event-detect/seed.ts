// seed: emulate が作った LLM イベントのうち Clef の判定も通ったものを、ローカル D1 にイベントとして作る。
// 書き込み先はローカル D1（.wrangler/state 配下の SQLite）だけで、INSERT のみ。既存の行は更新も削除もしない。
// 本番・staging の D1 には触れない（wrangler は使わず、SQLite のファイルを直接開く）。
// すでに作った自動作成分の直しは seed-fix.ts（seed --fix）。ここの規則（参考 URL・配布数・終了日の推定）を同じ形で当てる。
// 実装は seed/ に分けてあり、ここは公開する値と型をまとめて出すだけ。

export {
  assertDay,
  compactStamp,
  DEFAULT_SEED_SINCE,
  type EndedEstimate,
  estimateEnded,
  isEndUnknown,
  isStaleStart,
  jstDayOf,
  jstDayOfTime,
  jstDayToUtcIso,
  resolveEnd,
  STALE_ENDED_DAYS
} from './seed/dates'
export {
  assertColumns,
  assertInside,
  assertLocalDbPath,
  backupDatabase,
  type Cell,
  type ColumnCheck,
  checkColumns,
  countRows,
  insertRows,
  type LocalState,
  openLocalDb,
  type RowCounts,
  readLocalState,
  TABLES,
  WRITTEN_COLUMNS
} from './seed/db'
export {
  APP_UNSUPPORTED_STORES,
  type PostRecord,
  readPostRecords,
  readSeedEvents,
  readStoreMarks,
  type SeedEvent,
  sharedPostScan
} from './seed/input'
export {
  acstaSummary,
  DEFAULT_TITLE_CONCURRENCY,
  describeSeed,
  type SeedRun,
  type SeedRunOptions,
  seedReport,
  titleCounts
} from './seed/report'
export {
  applySeed,
  runSeed,
  type SeedWriteOptions
} from './seed/run'
export {
  type AnnounceStartType,
  firstMentions,
  isReplyKind,
  replyMentions,
  selectSeedEvents
} from './seed/select'
export type {
  PostInfo,
  QuantitySummary,
  ReferenceType,
  SeedPlan,
  SeedReference,
  SeedSelection,
  SeedSelectOptions,
  SeedStage
} from './seed/select-types'
export {
  checkTitle,
  d1CategoriesByTitle,
  d1TitleKey,
  describeReject,
  gateTitle,
  isExampleTitle,
  type NamingStats,
  normalizeTitle,
  squeezeJapaneseSpaces,
  type TitleAdoption,
  type TitleGateReject,
  type TitleMode,
  type TitleReject,
  type TitleRejectReason,
  type TitleSource
} from './seed/title-adoption'
export {
  type AcstaVerdict,
  categoryOf,
  DEFAULT_TITLES,
  eventTitle,
  explainTitle,
  GENERIC_TITLES,
  judgeAcsta,
  MAX_LIMITED_QUANTITY,
  MIN_LIMITED_QUANTITY,
  type SeedCategory,
  seedNameTerms,
  TITLE_LIMIT,
  TITLE_REWRITES,
  type TitleExplanation,
  usableQuantity
} from './seed/title-rules'
