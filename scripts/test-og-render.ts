import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import {
  assertCoverage,
  assertEventViewShapes,
  assertFixtureShapes,
  assertPng,
  heightOf,
  loadPrototypeManifest
} from './lib/og-render-assertions'
import { buildRenderCases, loadRealInputs, OG_EVENT_CASES } from './lib/og-render-cases'
import { fixtureInputs, type OgRenderInputs } from './lib/og-render-fixtures'
import { createOgRenderMiniflare } from './lib/og-render-worker'

// 本番と同じsatori standalone + resvg WASMをworkerdで実行し、イベントOG画像と投稿画像がPNGになることを検証する。
// 既定の入力は scripts/lib/og-render-fixtures.ts の決定的なフィクスチャで、.cache が無い CI でもそのまま動く。
// --real-data を付けると .cache/og-lab/events.json の実データで描き、承認済みの試作 .cache/og-lab/out/v2/manifest.json と行を突き合わせる（ローカル専用）。
// --write を付けると投稿画像を .cache/og-lab/out/ に書き出す（フィクスチャは prod-fixtures/、実データは prod/。prod/ は v2 と見比べる用）。
const root = resolve(import.meta.dirname, '..')
const write = process.argv.includes('--write')
const realData = process.argv.includes('--real-data')
const OUT_DIR = resolve(root, realData ? '.cache/og-lab/out/prod' : '.cache/og-lab/out/prod-fixtures')
const MANIFEST_PATH = resolve(root, '.cache/og-lab/out/v2/manifest.json')

const inputs: OgRenderInputs = realData ? loadRealInputs() : fixtureInputs
console.log(
  realData
    ? 'Input: real events (.cache/og-lab/events.json)'
    : 'Input: deterministic fixtures (scripts/lib/og-render-fixtures.ts)'
)

const { postSnapshots, renderCases, usedStoreKeys } = buildRenderCases(inputs)
const { mf, postSocial } = await createOgRenderMiniflare(usedStoreKeys)
const manifest = realData ? loadPrototypeManifest(MANIFEST_PATH) : new Map<string, string[]>()

const bodyOf = async (response: { arrayBuffer: () => Promise<ArrayBuffer> }): Promise<Uint8Array> =>
  new Uint8Array(await response.arrayBuffer())

try {
  for (const { post: item, snapshot } of postSnapshots) assertCoverage(item, snapshot)
  console.log(`Coverage holds on every side (${postSnapshots.length} posts): shown rows + "more" = input events`)
  if (!realData) {
    assertFixtureShapes(postSnapshots)
    assertEventViewShapes(inputs.eventRoles)
    console.log('Fixture shapes hold (more / empty / special / repeated dates / merged stores / avatars)')
  }

  for (const name of Object.keys(OG_EVENT_CASES)) {
    const response = await mf.dispatchFetch(`http://localhost/og/events/test.png?case=${name}`)
    const body = await bodyOf(response)
    assert.equal(response.status, 200, new TextDecoder().decode(body.slice(0, 300)))
    assertPng(body, 1200, 630)
    if (write) await Bun.write(resolve(root, `.cache/og-render-${name}.png`), body)
    console.log(`OG render passed in workerd (${name}): 1200x630, ${body.length} bytes`)
  }

  // renderOgPng は 1200x630 と 1200x675 だけを受け付ける。
  for (const height of [630, 675]) {
    const response = await mf.dispatchFetch(`http://localhost/height?value=${height}`)
    assert.equal(response.status, 200)
    assertPng(await bodyOf(response), 1200, height)
  }
  for (const height of [0, 600, 631, 1200]) {
    const response = await mf.dispatchFetch(`http://localhost/height?value=${height}`)
    assert.equal(response.status, 400, `height ${height} must be rejected`)
  }
  console.log('renderOgPng accepts 630 / 675 and rejects other heights')

  const mismatches: string[] = []
  for (const item of renderCases) {
    const image = item.snapshot.images[item.index]
    const response = await postSocial(item.snapshot, item.index)
    const body = await bodyOf(response)
    assert.equal(response.status, 200, `${item.file}: ${new TextDecoder().decode(body.slice(0, 300))}`)
    assert.equal(response.headers.get('content-type'), 'image/png')
    assertPng(body, 1200, heightOf(image))
    if (write) await Bun.write(resolve(OUT_DIR, `${item.file}.png`), body)
    const expected = manifest.get(item.file)
    if (expected !== undefined) {
      const actual = item.eventIds.map((id) => id.slice(0, 8))
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        mismatches.push(`${item.file}: prototype ${JSON.stringify(expected)} / production ${JSON.stringify(actual)}`)
      }
    }
    console.log(`Social render passed in workerd (${item.file}): 1200x${heightOf(image)}, ${body.length} bytes`)
  }
  if (manifest.size > 0) {
    assert.deepEqual(mismatches, [], `rows differ from the approved prototype:\n${mismatches.join('\n')}`)
    console.log(
      `Rows match the prototype manifest (${renderCases.filter((item) => manifest.has(item.file)).length} images)`
    )
  }

  // index が整数でない・負・範囲外のときは描かずに例外にする。
  const [first] = renderCases
  for (const index of [-1, 1.5, first.snapshot.images.length, 99]) {
    const response = await postSocial(first.snapshot, index)
    assert.equal(response.status, 400, `index ${index} must be rejected`)
  }
  console.log('Out-of-range image indexes are rejected')
} finally {
  await mf.dispose()
}
