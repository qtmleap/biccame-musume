/**
 * 本番ビルド（workers/web/dist/client）を静的配信する E2E 専用サーバー。
 *   bun e2e/fixtures/serve-app-dist.ts
 * `vite preview` は Worker を起動して .wrangler/state に書き込むため使わない。
 * API は各 spec がブラウザ側で差し替えるため、ここまで届いた API は 404 にして index.html で隠さない。
 */
import { existsSync } from 'node:fs'
import { extname, resolve } from 'node:path'

const HOST = '127.0.0.1'
const PORT = 15320
const root = resolve(import.meta.dirname, '../../workers/web/dist/client')
const indexPath = resolve(root, 'index.html')

if (!existsSync(indexPath)) throw new Error('App build output is missing: run bun run build')

/** 配信対象外のパスは null。本番の single-page-application 設定と同じく、画面の URL は index.html を返す。 */
const resolveFile = (pathname: string): string | null => {
  if (/^\/(api|cdn-cgi|__event-detect)\//.test(pathname)) return null
  const path = resolve(root, `.${pathname}`)
  if (path !== root && !path.startsWith(`${root}/`)) return null
  // 欠けたアセットは index.html で隠さず、404 として検出する。
  return extname(pathname) === '' ? indexPath : path
}

Bun.serve({
  hostname: HOST,
  port: PORT,
  fetch: async (request) => {
    const path = resolveFile(decodeURIComponent(new URL(request.url).pathname))
    if (path === null) return new Response('Not Found', { status: 404 })
    const file = Bun.file(path)
    return (await file.exists()) ? new Response(file) : new Response('Not Found', { status: 404 })
  }
})

console.log(`Serving ${root} on http://${HOST}:${PORT}`)
