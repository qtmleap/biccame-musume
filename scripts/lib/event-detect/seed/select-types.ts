import type { DetectPostKind } from '@biccame/shared/event-detect/post'
import type { LocalState } from './db'
import type { SeedEvent } from './input'
import type { NamingStats, TitleNaming, TitleSource } from './title-adoption'
import type { SeedCategory } from './title-rules'

// seed の絞り込み（select.ts）の入力・出力の型。

export const REFERENCE_TYPES = ['announce', 'start', 'end'] as const

export type ReferenceType = (typeof REFERENCE_TYPES)[number]

/** 参考 URL。kind は選んだ投稿の種類（レポートに残す） */
export type SeedReference = { type: ReferenceType; url: string; kind: DetectPostKind }

/** 作るイベント 1 件。日付は *Day が JST の暦日、それ以外が D1 に書く UTC の ISO */
export type SeedPlan = {
  emulatedId: string
  store: string
  item: string
  /** 採用したタイトル（D1 に書く題） */
  title: string
  /** ルールベースの題（explainTitle）。--titles rule ではこれが title */
  ruleTitle: string
  /** Haiku が返した題（正規化後）。--titles rule・呼び出し失敗のときは null */
  llmTitle: string | null
  titleSource: TitleSource
  /** fallback になった理由（reason または reason(detail)）。fallback 以外は null */
  titleReject: string | null
  category: SeedCategory
  startDay: string
  endDay: string | null
  endedDay: string | null
  startDate: string
  endDate: string | null
  endedAt: string | null
  limitedQuantity: number | null
  isPreliminary: boolean
  references: SeedReference[]
  /** 終了日（endedAt）を、終了の情報が無いイベントの最後の言及から推定して入れた（estimateEnded）。レポートで見分ける */
  endedAtEstimated: boolean
  /** 代表投稿の is_event の確率（Clef） */
  clef: number
  /** そのイベントの言及数 */
  mentions: number
}

export type SeedStage = { label: string; excluded: number; remaining: number }

/** 参考 URL を組み立てるのに要る投稿の項目（posts.jsonl の screenName と kind） */
export type PostInfo = { screenName: string; kind: DetectPostKind }

export type SeedSelectOptions = {
  events: readonly SeedEvent[]
  /** 投稿 ID → Clef の is_event の確率 */
  clef: ReadonlyMap<string, number>
  threshold: number
  /** startDate（JST の暦日）がこの日以降 */
  since?: string
  /** startDate（JST の暦日）がこの日より前 */
  before?: string
  /** D1 の正解データ（gold.json）。本番の D1 と同じ内容 */
  gold: readonly { stores: readonly string[]; startDate: string; referenceUrls: readonly { url: string }[] }[]
  /**
   * D1 の正解データ（gold）のタイトルと category。命名の題が D1 の既存タイトルとちょうど一致したとき、
   * その category に今回のイベントの category があるかを確かめる。省略するとこの検査はしない。
   */
  d1Titles?: readonly { title: string; category: string }[]
  /** ローカル D1 の既存行。--force のときは渡さず、ローカル D1 との照合を省く */
  local?: LocalState
  /** characters.json の店舗キー */
  storeKeys: ReadonlySet<string>
  /** storeKeys にあっても作らない店舗キー（ビッカメ娘ではない店舗。readStoreMarks）。省略するとこの絞り込みはしない */
  nonBiccameStores?: ReadonlySet<string>
  /** storeKeys にあっても作らない店舗キー（アプリが読めないもの。APP_UNSUPPORTED_STORES） */
  unsupportedStores?: ReadonlySet<string>
  /** タイトルから取り除くキャラ名・店舗名（seedNameTerms） */
  names: readonly string[]
  /** 店舗キー → [キャラ名, 店舗の短い名前?]（readStoreNames）。命名の「入れてはいけない語」と検査に使う */
  storeNames?: ReadonlyMap<string, readonly string[]>
  lookupScreenNames: (ids: ReadonlySet<string>) => Promise<ReadonlyMap<string, string>>
  /** 投稿 ID → 投稿の種類（original / reply / quote / retweet）。lookupScreenNames と同じ ID の集合で呼ぶ。告知・開始はリプライ以外から選ぶ */
  lookupKinds: (ids: ReadonlySet<string>) => Promise<ReadonlyMap<string, DetectPostKind>>
  /** 省略は --titles rule（ルールベースの題だけ）。指定すると Haiku で命名して、検査に通った題を採用する */
  naming?: TitleNaming
  /** 開始日の新しい順に先頭 N 件だけ作る */
  limit?: number
  /** 実行時刻（ISO）。開始日が今日より後なら is_preliminary にする */
  now: string
}

export type SeedSelection = {
  plans: SeedPlan[]
  stages: SeedStage[]
  /**
   * 題を付けられず、作らないことにした LLM イベント（ルールの題に戻した後の題が品質ゲートに落ちたもの。gateTitle）。
   * --titles rule と、Haiku の題を採用したイベントは対象外
   */
  untitled: {
    emulatedId: string
    store: string
    startDay: string
    item: string
    ruleTitle: string
    /** Haiku が返した題。呼び出しに失敗したときは null */
    llmTitle: string | null
    /** ゲートに落ちた理由（reason または reason(detail)） */
    reason: string
  }[]
  /** 同じ店舗・開始日・題の LLM イベントを 1 件にまとめて除いた数と例 */
  duplicates: { dropped: number; examples: { store: string; startDay: string; title: string; kept: string }[] }
  longTitles: { title: string; item: string }[]
  /** endDate が startDate より前だったため null にしたイベント */
  endBeforeStart: { count: number; examples: { emulatedId: string; startDay: string; endDay: string }[] }
  /** 暦日として読めず null にした endDate・endedAt の数 */
  invalidDays: number
  /** 参考 URL の投稿が posts.jsonl に無く、その種別を作れなかった数 */
  missingPosts: number
  /** 最初の告知・開始の言及がリプライ（リツイート）のため作らなかったイベントの数（どちらがリプライだったか。both=両方） */
  replyFirst: { announce: number; start: number; both: number }
  /** 店舗がビッカメ娘ではない（characters.json の is_biccame_musume が false）ため作らなかったイベントの数（店舗別、多い順） */
  notBiccameMusume: { count: number; byStore: { store: string; count: number }[] }
  /** 一般則（〜たん）で取り除いた語 */
  generic: { item: string; removed: string[] }[]
  /** 配布数が MIN_LIMITED_QUANTITY 未満のため limited_quantity にも先着の条件にも使わなかった作成予定のイベント */
  discardedQuantities: QuantitySummary
  /** 配布数が MAX_LIMITED_QUANTITY を超えるため limited_quantity にも先着の条件にも使わなかった作成予定のイベント */
  oversizedQuantities: QuantitySummary
  /** 終了の情報が無く、最後の言及から STALE_ENDED_DAYS 日以上たっていて、終了日を推定で入れた作成予定のイベントの数 */
  estimatedEnded: number
  /** 終了が分からないまま止まっている（isEndUnknown）ため作らなかったイベントの数 */
  endUnknown: number
  /** --titles llm の命名の結果。rule のときは undefined */
  naming: NamingStats | undefined
}

/** 配布数を使わなかったイベントの集計（数・配布数別・例） */
export type QuantitySummary = {
  count: number
  byQuantity: { quantity: number; count: number }[]
  examples: { emulatedId: string; startDay: string; title: string; quantity: number }[]
}
