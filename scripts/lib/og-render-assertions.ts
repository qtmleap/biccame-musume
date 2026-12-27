import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { socialEventView } from '@biccame/shared/domain/social-post'
import type { Event } from '@biccame/shared/schemas/event.dto'
import type {
  SocialEventView,
  SocialImage,
  SocialRow,
  SocialSide,
  SocialSnapshot,
  SocialSummaryImage
} from '@biccame/shared/social'
import { z } from 'zod'
import type { EventRole, OgRenderInputs, PostCase } from './og-render-fixtures'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const MAX_BYTES = 5 * 1024 * 1024

export const assertPng = (body: Uint8Array, width: number, height: number): void => {
  assert.deepEqual([...body.slice(0, 8)], PNG_SIGNATURE)
  const view = new DataView(body.buffer)
  assert.deepEqual([view.getUint32(16), view.getUint32(20)], [width, height])
  assert.ok(body.byteLength < MAX_BYTES, `PNG exceeds 5MB: ${body.byteLength}`)
}
export const heightOf = (image: SocialImage): number => (image.type === 'event' ? 630 : 675)

// 試作の manifest.json の eventsUsed（uuid 先頭8桁）。同名の画像に載るイベントと、並びまで一致するかを調べる。
// フィクスチャの uuid は試作と無関係なので、突き合わせは --real-data のときだけ。試作が無ければ警告して飛ばす。
const manifestSchema = z.array(z.object({ file: z.string().nonempty(), eventsUsed: z.array(z.string().nonempty()) }))
export const loadPrototypeManifest = (path: string): Map<string, string[]> => {
  if (!existsSync(path)) {
    console.warn(`Prototype manifest not found (skipping the row comparison): ${path}`)
    return new Map()
  }
  const parsed = manifestSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
  if (!parsed.success) throw new Error(`Invalid prototype manifest: ${parsed.error.message}`)
  return new Map(parsed.data.map((entry) => [entry.file.replace(/\.png$/, ''), entry.eventsUsed]))
}

const summaryImages = (snapshot: SocialSnapshot, side: SocialSide): SocialSummaryImage[] =>
  snapshot.images.filter((image): image is SocialSummaryImage => image.type === 'summary' && image.side === side)
const rowsOf = (snapshot: SocialSnapshot, side: SocialSide): SocialRow[] =>
  summaryImages(snapshot, side).flatMap((image) => image.rows)
const rowCounts = (snapshot: SocialSnapshot, side: SocialSide): number[] =>
  summaryImages(snapshot, side).map((image) => image.rows.length)
const moreOf = (snapshot: SocialSnapshot, side: SocialSide): number[] =>
  summaryImages(snapshot, side).flatMap((image) => (image.more === undefined ? [] : [image.more]))

// 片側ごとに「表示した行の元イベント ＋ ほか N件 ＝ 入力の件数」で、表示した分と隠れた分に重複や欠けがないことを確かめる。
export const assertCoverage = (item: PostCase, snapshot: SocialSnapshot): void => {
  const sides: [SocialSide, Event[]][] = [
    ['starting', item.starting],
    ['ending', item.ending]
  ]
  for (const [side, input] of sides) {
    const images = summaryImages(snapshot, side)
    const shown = images.flatMap((image) => image.rows.flatMap((row) => row.eventIds))
    const hidden = images.flatMap((image) => image.hiddenEventIds)
    assert.equal(
      shown.length + moreOf(snapshot, side).reduce((sum, more) => sum + more, 0),
      input.length,
      `${item.name} ${side}: shown ${shown.length} + more does not match the input ${input.length}`
    )
    assert.deepEqual(
      [...shown, ...hidden].toSorted(),
      input.map((event) => event.uuid).toSorted(),
      `${item.name} ${side}: shown and hidden events differ from the input`
    )
  }
}

// フィクスチャが網羅するケースの形。入力を直した拍子に網羅が崩れても、PNG が描けるだけで通らないよう固定する。
const fixtureShapes: Record<string, (snapshot: SocialSnapshot) => void> = {
  // 4行の1枚。店舗違いの同内容は1行（2店舗）、1日のみ、終了日未定、対象の娘が店舗と違う行（終了側）がある。
  'daily-H2': (snapshot) => {
    assert.deepEqual(rowCounts(snapshot, 'starting'), [4])
    assert.ok(rowsOf(snapshot, 'starting').some((row) => row.stores.length === 2 && row.eventIds.length === 2))
    assert.ok(rowsOf(snapshot, 'starting').some((row) => row.period === '1日のみ'))
    assert.ok(rowsOf(snapshot, 'starting').some((row) => row.period === '終了日未定'))
    assert.ok(rowsOf(snapshot, 'ending').some((row) => row.target !== null))
  },
  'daily-H2-many': (snapshot) => {
    assert.deepEqual(rowCounts(snapshot, 'starting'), [4, 2])
    assert.deepEqual(rowCounts(snapshot, 'ending'), [4, 1])
    assert.deepEqual([...moreOf(snapshot, 'starting'), ...moreOf(snapshot, 'ending')], [])
  },
  // 8行ちょうど（4 + 4）は「ほか N件」が出ない。元イベントは行数より多い（9件）。
  'daily-H2-more': (snapshot) => {
    assert.deepEqual(rowCounts(snapshot, 'starting'), [4, 4])
    assert.deepEqual(moreOf(snapshot, 'starting'), [])
    assert.deepEqual(
      summaryImages(snapshot, 'starting').map((image) => image.total),
      [9, 9]
    )
  },
  // 9行目以降の4行（元イベント6件）は「ほか 6件」。隠れた行数（4）とは違う。
  'daily-H2-over': (snapshot) => {
    assert.deepEqual(rowCounts(snapshot, 'starting'), [4, 4])
    assert.deepEqual(moreOf(snapshot, 'starting'), [6])
    assert.equal(summaryImages(snapshot, 'starting')[1].total, 14)
  },
  'daily-H2-empty': (snapshot) => {
    assert.ok(snapshot.images.some((image) => image.type === 'empty' && image.side === 'ending'))
    assert.deepEqual(rowCounts(snapshot, 'starting'), [3])
    assert.deepEqual(rowCounts(snapshot, 'ending'), [])
  },
  'daily-H2-special': (snapshot) => {
    const avatars = rowsOf(snapshot, 'starting').flatMap((row) => row.avatars)
    assert.ok(avatars.includes('secret') && avatars.includes('other'))
  },
  // 毎週は左端の日付が付く。同じ日付が続く行は先頭だけに残るので、日付のある行と無い行の両方が出る。
  'weekly-H2': (snapshot) => {
    for (const side of ['starting', 'ending'] as const) {
      const dates = rowsOf(snapshot, side).map((row) => row.date)
      assert.ok(dates.some((date) => date !== null) && dates.some((date) => date === null), `${side}: dates ${dates}`)
    }
  },
  'weekly-H2-special': (snapshot) => {
    const avatars = rowsOf(snapshot, 'starting').flatMap((row) => row.avatars)
    assert.ok(avatars.includes('secret') && avatars.includes('other'))
    assert.equal(snapshot.kind, 'weekly')
  }
}
export const assertFixtureShapes = (postSnapshots: { post: PostCase; snapshot: SocialSnapshot }[]): void => {
  for (const { post: item, snapshot } of postSnapshots) {
    const check = fixtureShapes[item.name]
    assert.ok(check !== undefined, `${item.name}: no shape check`)
    check(snapshot)
  }
}

const eventViewShapes: Record<EventRole, (view: SocialEventView) => void> = {
  single: (view) => {
    assert.deepEqual(view.avatars, ['seiseki'])
    assert.notEqual(view.target, null)
  },
  multi: (view) => {
    assert.equal(view.avatars.length, 3)
    assert.equal(view.stores.length, 4)
  },
  secret: (view) => assert.deepEqual(view.avatars, ['secret']),
  other: (view) => assert.deepEqual(view.avatars, ['other'])
}
export const assertEventViewShapes = (eventRoles: OgRenderInputs['eventRoles']): void => {
  for (const [role, event] of eventRoles) eventViewShapes[role](socialEventView(event))
}
