import { Buffer } from 'node:buffer'
import { existsSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { isSpecialCharacter } from '@biccame/shared/domain/event-character'
import type { StoreKey } from '@biccame/shared/schemas/store.dto'
import type { SocialSnapshot } from '@biccame/shared/social'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { OG_EVENT_CASES } from './og-render-cases'

const root = resolve(import.meta.dirname, '../..')
const OG_ASSET_DIR = resolve(root, 'workers/web/public')

/* ------------------------------------------------------------------ */
/* workerd 上の Worker（本番と同じ描画経路）                                */
/* ------------------------------------------------------------------ */

const entry = `
import { renderEventOgImage, renderOgPng } from './workers/web/src/api/lib/og-event-image.ts'
import { eventOgPlace } from './packages/shared/src/domain/og-event-place.ts'
import { renderSocialImage } from './workers/web/src/api/lib/social-image.ts'
import { SocialSnapshotSchema } from './packages/shared/src/social.ts'
import { createElement } from 'react'
const cases = ${JSON.stringify(OG_EVENT_CASES)}
const respond = async (render) => {
  try {
    return new Response(await render(), { headers: { 'content-type': 'image/png' } })
  } catch (error) {
    return new Response(String(error), { status: 400 })
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/social') {
      // スナップショットと添字を受け取り、保存された内容だけで1枚描く（データベースは使わない）。
      const body = await request.json()
      const parsed = SocialSnapshotSchema.safeParse(body.snapshot)
      if (!parsed.success) return new Response(parsed.error.message, { status: 400 })
      return respond(() => renderSocialImage(env, parsed.data, body.index))
    }
    if (url.pathname === '/height') {
      // renderOgPng の許可リスト（630 / 675 以外は例外）。
      const height = Number(url.searchParams.get('value'))
      const element = createElement('div', { style: { display: 'flex', width: 1200, height, background: '#ffe4e4' } })
      return respond(() => renderOgPng(env, url.origin, element, height))
    }
    const event = cases[url.searchParams.get('case')]
    return respond(() => renderEventOgImage(env, url.origin, {
      title: event.title, startDate: new Date('2026-10-04T00:00:00Z'),
      endDate: new Date('2026-10-12T00:00:00Z'), limitedQuantity: event.limitedQuantity, place: eventOgPlace(event)
    }))
  }
}`

const bundleWorker = async () => {
  const result = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'og-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    outdir: 'out',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    jsx: 'automatic',
    // nodejs_compat相当。Node APIは実行時にworkerdが提供する。
    external: ['fs', 'path', 'crypto', 'node:*'],
    alias: { '@': resolve(root, 'workers/web/src/app'), '@api': resolve(root, 'workers/web/src/api') },
    plugins: [
      {
        name: 'harfbuzz-workers',
        setup(build) {
          // Viteと同じく、bare importだけをWorkers版に置換する（サブパスは実体を参照する）。
          build.onResolve({ filter: /^harfbuzzjs$/ }, () => ({
            path: resolve(root, 'workers/web/src/api/lib/harfbuzz-workers.ts')
          }))
        }
      }
    ],
    loader: { '.wasm': 'file' },
    assetNames: '[name]'
  })
  const modules: Record<string, { type: 'esm' | 'wasm'; contents: string | Uint8Array<ArrayBuffer> }> = {}
  for (const file of result.outputFiles) {
    const name = basename(file.path)
    if (name.endsWith('.js')) {
      // esbuildのfile loaderが出すURL文字列をworkerdのWASM module importへ置き換える。
      modules['index.js'] = {
        type: 'esm',
        contents: file.text.replace(/var (\w+) = "\.\/(\w[\w.-]*\.wasm)";/g, 'import $1 from "./$2";')
      }
    } else modules[name] = { type: 'wasm', contents: new Uint8Array(file.contents) }
  }
  return modules
}

/* ------------------------------------------------------------------ */
/* ASSETS の代わり（フォントと、画像に出る娘の丸 PNG）                         */
/* ------------------------------------------------------------------ */

// 画像に出る娘の丸 PNG は、ビルド時に作られた workers/web/public/og/avatars/ の実物を使う（missingKey だけは載せない）。
const loadAssetFiles = (usedStoreKeys: Set<StoreKey | 'secret' | 'other'>) => {
  const assetFiles = new Map<string, Buffer>(
    ['500', '700'].map((weight) => [
      `/fonts/zen-maru-gothic-${weight}.woff`,
      readFileSync(resolve(OG_ASSET_DIR, `fonts/zen-maru-gothic-${weight}.woff`))
    ])
  )
  const avatarKeys = [...usedStoreKeys].filter((key): key is StoreKey => !isSpecialCharacter(key))
  const missingAvatars = avatarKeys.filter((key) => !existsSync(resolve(OG_ASSET_DIR, `og/avatars/${key}.png`)))
  if (missingAvatars.length > 0) {
    console.warn(`Avatar PNGs are not built yet (the fallback mark is drawn instead): ${missingAvatars.join(', ')}`)
  }
  for (const key of avatarKeys.filter((candidate) => !missingAvatars.includes(candidate))) {
    assetFiles.set(`/og/avatars/${key}.png`, readFileSync(resolve(OG_ASSET_DIR, `og/avatars/${key}.png`)))
  }
  return assetFiles
}

const assetTypes: Record<string, string> = { woff: 'font/woff', png: 'image/png' }

const assetWorker = (assetFiles: Map<string, Buffer>) => `
  const files = ${JSON.stringify(Object.fromEntries([...assetFiles].map(([path, data]) => [path, Buffer.from(data).toString('base64')])))};
  const types = ${JSON.stringify(assetTypes)};
  export default { fetch(request) {
    const path = new URL(request.url).pathname;
    const data = files[path];
    // 本番の ASSETS（not_found_handling = single-page-application）と同じく、無いパスは 200 の HTML を返す。
    if (!data) return new Response('<!doctype html><html></html>', { headers: { 'content-type': 'text/html' } });
    return new Response(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { headers: { 'content-type': types[path.split('.').pop()] } });
  } }`

/** 描画用 Worker と ASSETS 代わりの Worker を立てる。呼び出し側で mf.dispose() する。 */
export const createOgRenderMiniflare = async (usedStoreKeys: Set<StoreKey | 'secret' | 'other'>) => {
  const modules = await bundleWorker()
  const assets = assetWorker(loadAssetFiles(usedStoreKeys))
  const mf = new Miniflare({
    workers: [
      {
        config: {
          type: 'worker',
          name: 'og-render-test',
          compatibilityDate: '2026-05-11',
          compatibilityFlags: ['nodejs_compat'],
          env: { ASSETS: { type: 'worker', worker: 'assets' } },
          manifest: { mainModule: 'index.js', modules }
        }
      },
      {
        config: {
          type: 'worker',
          name: 'assets',
          compatibilityDate: '2026-05-11',
          manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: assets } } }
        }
      }
    ]
  })
  const postSocial = (snapshot: SocialSnapshot, index: number) =>
    mf.dispatchFetch('http://localhost/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ snapshot, index })
    })
  return { mf, postSocial }
}
