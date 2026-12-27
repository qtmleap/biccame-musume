import { dayjs } from '../../timeline/utils/dayjs'

// seed の日付の計算（JST の暦日・終了日の推定）と、seed/ の各モジュールで共有する小さな関数。

const JST_OFFSET_MS = 9 * 3_600_000
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * JST の暦日（YYYY-MM-DD）→ その日の JST 0 時を表す UTC の ISO（前日 15:00:00.000Z）。
 * 日付計算は UTC のエポックミリ秒で行い、実行環境のタイムゾーンに依存させない。存在しない日付は undefined。
 */
export const jstDayToUtcIso = (day: string) => {
  const match = DAY_PATTERN.exec(day)
  if (!match) return undefined
  const utcMidnight = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  // 2026-02-30 のように翌月へ繰り上がる日付は、往復すると元の文字列に戻らない
  if (dayjs(utcMidnight).toISOString().slice(0, 10) !== day) return undefined
  return dayjs(utcMidnight - JST_OFFSET_MS).toISOString()
}

/** --since / --before に使う暦日（YYYY-MM-DD）。暦として正しくなければ止まる */
export const assertDay = (name: string, raw: string) => {
  if (jstDayToUtcIso(raw) === undefined) throw new Error(`${name} must be a calendar date (YYYY-MM-DD): ${raw}`)
  return raw
}

/** 期間の既定の下限。D1 の既存イベントは 2023 年以降に集中している（--all-years で外す） */
export const DEFAULT_SEED_SINCE = '2023-01-01'

/** ISO 日時（Z 付きでも +00:00 でも）→ JST の暦日（YYYY-MM-DD）。読めなければ undefined */
export const jstDayOf = (iso: string) => {
  const time = Date.parse(iso)
  return Number.isNaN(time)
    ? undefined
    : dayjs(time + JST_OFFSET_MS)
        .toISOString()
        .slice(0, 10)
}

const DAY_MS = 86_400_000

/** エポックミリ秒 → JST の暦日（YYYY-MM-DD）。表せない値は undefined */
export const jstDayOfTime = (time: number) => {
  const shifted = dayjs(time + JST_OFFSET_MS)
  return Number.isFinite(time) && shifted.isValid() ? shifted.toISOString().slice(0, 10) : undefined
}

/** YYYY-MM-DD → 1970-01-01 からの日数（日の差を数えるため） */
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / DAY_MS

/**
 * 終了予定日も終了日も無いイベントを「開催中」のまま残さないための日数。
 * 最後に言及された日（JST）から今日（JST）までがこの日数以上なら、その日を終了日（ended_at）とみなす。
 * 根拠: 終了の報告も終了予定日も無いイベントは、最後に言及された日を終了とみなす推定。アプリは終了予定日も終了日も無い
 * イベントを永久に「開催中」と表示するので、今も配布中かもしれない直近のものだけを null のまま残す。
 */
export const STALE_ENDED_DAYS = 30

/** 終了日の推定の結果。estimated=入れる / fresh=最後の言及から STALE_ENDED_DAYS 日未満（今も配布中かもしれない）/ before_start=開始日より前になる */
export type EndedEstimate = { kind: 'estimated'; day: string } | { kind: 'fresh' } | { kind: 'before_start' }

/** lastSeen（最後の言及の時刻。エポックミリ秒）・開始日（JST の暦日）・今日（JST の暦日）から、終了日を推定する */
export const estimateEnded = (lastSeen: number, startDay: string, today: string): EndedEstimate => {
  const lastDay = jstDayOfTime(lastSeen)
  if (lastDay === undefined || lastDay < startDay) return { kind: 'before_start' }
  return dayNumber(today) - dayNumber(lastDay) >= STALE_ENDED_DAYS
    ? { kind: 'estimated', day: lastDay }
    : { kind: 'fresh' }
}

/** 開始日（JST の暦日）が、今日（JST の暦日）から STALE_ENDED_DAYS 日以上前か（ちょうど STALE_ENDED_DAYS 日前を含む） */
export const isStaleStart = (startDay: string, today: string) =>
  dayNumber(today) - dayNumber(startDay) >= STALE_ENDED_DAYS

/**
 * 終了の情報が無いまま止まっているイベントか。kind は終了予定日も終了日も無いときの estimateEnded の結果で、
 * 終了の情報があるときは 'has_end'。次の 3 つが全部当てはまると止まっている:
 *  1. 終了予定日も終了日も無い 2. 最後の言及が開始日より前で、最後の言及の日を終了日に推定できない（before_start）
 *  3. 開始日が今日から STALE_ENDED_DAYS 日以上前
 * アプリは終了の情報が無いイベントを永久に「開催中」と表示する。告知したきり言及が無く、終了日を推定する材料も無いまま
 * 開始から日がたったイベントは、seed では作らず、seed --fix では削除する。最後の言及が最近のもの（fresh）は
 * 今も配布中かもしれないので、開始が古くても含めない。
 */
export const isEndUnknown = (kind: EndedEstimate['kind'] | 'has_end', startDay: string, today: string) =>
  kind === 'before_start' && isStaleStart(startDay, today)

/**
 * 終了予定日・終了日・最後の言及から、イベントの終了の情報を決める。
 * endDay=使える終了予定日（暦日として読め、開始日より前ではない）/ endedIso=使える終了日 /
 * estimate=終了予定日も終了日も使えないときだけ、最後の言及から推定した結果（それ以外は undefined）
 */
export const resolveEnd = (
  event: { endDate?: string; endedAt?: string; lastSeen: number },
  startDay: string,
  today: string
) => {
  const endIso = event.endDate === undefined ? undefined : jstDayToUtcIso(event.endDate)
  const endsBefore = event.endDate !== undefined && endIso !== undefined && event.endDate < startDay
  const endedIso = event.endedAt === undefined ? undefined : jstDayToUtcIso(event.endedAt)
  const endDay = event.endDate !== undefined && endIso !== undefined && !endsBefore ? event.endDate : null
  const estimate =
    endDay === null && endedIso === undefined ? estimateEnded(event.lastSeen, startDay, today) : undefined
  return { endIso, endsBefore, endedIso, endDay, estimate }
}

export const compactStamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

/** 店舗キーと JST の開始日の組。D1 に同じイベントがあるかの照合に使う */
export const storeDayKey = (store: string, day: string) => `${store}|${day}`

/** 比較の差を順に見て、最初に 0 でないものを返す（並べ替えの第 1 キー、第 2 キー…） */
export const chain = (...diffs: number[]) => diffs.reduce((first, diff) => (first !== 0 ? first : diff), 0)

/** undefined を null にする（D1 の NULL。`??` を使わずに書く） */
export const orNull = <T>(value: T | undefined) => (value === undefined ? null : value)

/** Map.groupBy（ES2024）の代わり。キーの出現順を保つ */
export const groupBy = <T>(items: readonly T[], keyOf: (item: T) => string) => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}
