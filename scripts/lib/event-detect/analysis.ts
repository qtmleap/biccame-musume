// 投稿の分析の入口。実装は analysis-core.ts・analysis-stats.ts・analysis-metrics.ts にあり、ここから再エクスポートする。

export {
  type Analysis,
  analyze,
  buildAccountMaps,
  eventWindow,
  type PostRow,
  type StoreAccount
} from './analysis-core'
export {
  type CoverageGap,
  coverageGaps,
  type EventSummary,
  type ExcludeStat,
  eventSummaries,
  excludeStats,
  isEndReport,
  type KeywordStat,
  keywordStats,
  type RescueStat,
  relatedPosts,
  rescueStats
} from './analysis-metrics'
export {
  type AccountStat,
  type EmulatedEntry,
  type EmulatedFile,
  EVENT_PROBABILITY_THRESHOLD,
  emulatedEndedDay,
  emulatedYearOf,
  type FilterStage,
  filterStages,
  isEmulatedEnded,
  type Judgements,
  missingGold,
  type PostRange,
  postStats,
  type StatCounts,
  type YearStat
} from './analysis-stats'
