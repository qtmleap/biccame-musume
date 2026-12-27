import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isSpecialCharacter, resolveEventCharacter } from '@biccame/shared/domain/event-character'
import {
  buildSummarySnapshot,
  jstDay,
  type SocialSummaryKind,
  socialEventView
} from '@biccame/shared/domain/social-post'
import { type Event, EventSchema } from '@biccame/shared/schemas/event.dto'
import { StoreKeySchema } from '@biccame/shared/schemas/store.dto'
import { type SocialImage, type SocialSnapshot, SocialSnapshotSchema } from '@biccame/shared/social'
import dayjs from 'dayjs'
import type { OgRenderInputs, PostCase } from './og-render-fixtures'

const EVENTS_PATH = resolve(import.meta.dirname, '../..', '.cache/og-lab/events.json')

/* ------------------------------------------------------------------ */
/* /events/:id 用の OG（1200x630）                                       */
/* ------------------------------------------------------------------ */

// 開催店舗の表示パターン: 店舗の娘が対象 / 別の娘が対象 / 並べきれない複数店舗 / 店舗が折り返す最長の組み合わせ
export const OG_EVENT_CASES = {
  single: {
    title: 'スマホ用カードケース+擬人化10周年記念アクキー',
    stores: ['chofu'],
    characterIds: [],
    limitedQuantity: 100
  },
  character: {
    title: 'ビッカメ娘11周年記念名刺',
    stores: ['chofu'],
    characterIds: ['seiseki'],
    limitedQuantity: null
  },
  many: {
    title: '8がつく店舗コラボ名刺',
    stores: ['hachioji', 'shibuhachi', 'yao', 'nagoya'],
    characterIds: [],
    limitedQuantity: 50
  },
  wrap: {
    title: 'スマホ用カードケース+擬人化10周年記念アクキー・デカ立川たんアクキー',
    stores: ['nagoyagate', 'abeno', 'ikenishi'],
    characterIds: ['seiseki'],
    limitedQuantity: 1000
  }
}

/* ------------------------------------------------------------------ */
/* 投稿画像の入力                                                         */
/* ------------------------------------------------------------------ */

/** 投稿の予定日時。その日（JST）の朝8時。毎朝は前日の 23:00Z、毎週はその週の月曜の朝。 */
export const scheduledAt = (day: string): string => dayjs(`${day}T08:00:00+09:00`).toISOString()

// 試作と同じ実データ（.cache/og-lab/events.json）から入力を作る。--real-data のときだけ読む。
export const loadRealInputs = (): OgRenderInputs => {
  if (!existsSync(EVENTS_PATH)) throw new Error(`--real-data needs the local prototype data: ${EVENTS_PATH}`)
  const parsed = EventSchema.array().safeParse(JSON.parse(readFileSync(EVENTS_PATH, 'utf8')))
  if (!parsed.success) throw new Error(`Invalid events: ${parsed.error.message}`)
  const events = parsed.data.filter((event) => event.isVerified)
  const pick = (prefix: string): Event => {
    const found = events.find((event) => event.uuid.startsWith(prefix))
    if (found === undefined) throw new Error(`Event ${prefix} is not public`)
    return found
  }

  const dayKey = (value: Date): string => jstDay(value).format('YYYY-MM-DD')
  const endOf = (event: Event): Date | null => {
    if (event.endedAt !== undefined) return event.endedAt
    return event.endDate === undefined ? null : event.endDate
  }
  const startsBetween = (from: string, to: string): Event[] =>
    events.filter((event) => dayKey(event.startDate) >= from && dayKey(event.startDate) <= to)
  const endsBetween = (from: string, to: string): Event[] =>
    events.filter((event) => {
      const end = endOf(event)
      return end !== null && dayKey(end) >= from && dayKey(end) <= to
    })

  // 特殊値（secret / other）の行を含む合成。実データの 2026-09-19 は開始11件で、特殊値の行は2枚目にずれるため4件だけ抜き出す。
  const specialStarting = [
    pick('bb47e64c'),
    pick('ef85a18f'),
    ...startsBetween('2026-09-19', '2026-09-19')
      .filter((event) => {
        const character = resolveEventCharacter(event)
        return character === undefined || !isSpecialCharacter(character)
      })
      .toSorted((a, b) => a.startDate.getTime() - b.startDate.getTime() || a.uuid.localeCompare(b.uuid))
      .slice(0, 2)
  ]

  const daily = (name: string, kind: SocialSummaryKind, day: string, to: string): PostCase => ({
    name,
    kind,
    day,
    starting: startsBetween(day, to),
    ending: endsBetween(day, to)
  })
  return {
    eventRoles: [
      ['single', pick('16e89d75')],
      ['multi', pick('578807af')],
      ['secret', pick('bb47e64c')],
      ['other', pick('ef85a18f')]
    ],
    postCases: [
      daily('daily-H2', 'daily', '2026-04-29', '2026-04-29'),
      daily('daily-H2-many', 'daily', '2026-07-26', '2026-07-26'),
      daily('daily-H2-more', 'daily', '2026-02-14', '2026-02-14'),
      daily('daily-H2-over', 'daily', '2026-08-31', '2026-08-31'),
      daily('daily-H2-empty', 'daily', '2026-08-22', '2026-08-22'),
      { ...daily('daily-H2-special', 'daily', '2026-09-19', '2026-09-19'), starting: specialStarting },
      daily('weekly-H2', 'weekly', '2026-03-09', '2026-03-15'),
      { ...daily('weekly-H2-special', 'weekly', '2026-09-14', '2026-09-20'), starting: specialStarting }
    ]
  }
}

export type RenderCase = {
  /** 出力ファイル名（拡張子なし）。試作と同じ名前にして見比べる。 */
  file: string
  snapshot: SocialSnapshot
  index: number
  /** 画像に載るイベントの uuid（試作の manifest.json の eventsUsed と突き合わせる）。 */
  eventIds: string[]
}

const snapshotOf = (input: unknown): SocialSnapshot => {
  const parsed = SocialSnapshotSchema.safeParse(input)
  if (!parsed.success) throw new Error(`Invalid social snapshot: ${parsed.error.message}`)
  return parsed.data
}

const imageEventIds = (image: SocialImage): string[] => {
  if (image.type === 'event') return [image.event.uuid]
  return image.type === 'summary' ? image.rows.flatMap((row) => row.eventIds) : []
}

/** 入力から投稿のスナップショットと描画ケースを組み立てる。usedStoreKeys は画像に出る丸アイコンのキー。 */
export const buildRenderCases = (inputs: OgRenderInputs) => {
  const postSnapshots = inputs.postCases.map((post) => {
    const snapshot = buildSummarySnapshot({
      kind: post.kind,
      scheduledAt: scheduledAt(post.day),
      starting: post.starting,
      ending: post.ending
    })
    if (snapshot === null) throw new Error(`${post.name}: no snapshot`)
    return { post, snapshot }
  })

  const summaryCases = postSnapshots.flatMap(({ post, snapshot }): RenderCase[] => {
    return snapshot.images.map((image, index) => {
      if (image.type === 'event') throw new Error(`${post.name}: unexpected event image`)
      // 同じ側の何枚目かを数えて、試作と同じ「-starting-1」のファイル名にする。
      const page = snapshot.images
        .slice(0, index + 1)
        .filter((candidate) => candidate.type !== 'event' && candidate.side === image.side).length
      return { file: `${post.name}-${image.side}-${page}`, snapshot, index, eventIds: imageEventIds(image) }
    })
  })

  // 追加・更新: single（店舗と別の娘が対象）/ multi（複数店舗）/ secret / other
  const eventCases = (['created', 'updated'] as const).flatMap((kind) =>
    inputs.eventRoles.map(([role, event]): RenderCase => {
      const view = socialEventView(event)
      return {
        file: `${kind}-D-${role}`,
        snapshot: snapshotOf({
          kind,
          key: `${kind}:${event.uuid}`,
          scheduledAt: scheduledAt('2026-10-12'),
          text: event.title,
          images: [{ type: 'event', event: view }]
        }),
        index: 0,
        eventIds: [event.uuid]
      }
    })
  )

  /** ASSETS に素材が無い娘の Avatar が「ビ」の丸印にフォールバックすることの確認用（試作には無い）。 */
  const usedStoreKeys = new Set(
    [...eventCases, ...summaryCases].flatMap(({ snapshot, index }) => {
      const image = snapshot.images[index]
      if (image.type === 'event') return image.event.avatars
      return image.type === 'summary' ? image.rows.flatMap((row) => row.avatars) : []
    })
  )
  const missingKey = StoreKeySchema.options.find((key) => !usedStoreKeys.has(key))
  if (missingKey === undefined) throw new Error('No unused store key for the missing avatar case')
  const fallbackCase: RenderCase = (() => {
    const base = eventCases[0]
    const image = base.snapshot.images[0]
    if (image.type !== 'event') throw new Error('Unexpected fallback base image')
    return {
      file: 'created-D-fallback',
      snapshot: snapshotOf({
        ...base.snapshot,
        images: [{ type: 'event', event: { ...image.event, avatars: [missingKey] } }]
      }),
      index: 0,
      eventIds: [image.event.uuid]
    }
  })()

  return { postSnapshots, renderCases: [...eventCases, ...summaryCases, fallbackCase], usedStoreKeys }
}
