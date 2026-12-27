import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:15320'

/**
 * 実アプリの本番ビルド（workers/web/dist/client）を配信して主要導線を検証する設定。
 * API と外部ホストは e2e/fixtures/app-api-stub.ts がブラウザ側で差し替える。
 */
export default defineConfig({
  testDir: '.',
  testMatch: [
    'app-public-journeys.spec.ts',
    'app-auth-journeys.spec.ts',
    'app-admin-journeys.spec.ts',
    'app-all-routes.spec.ts'
  ],
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 45000,
  expect: { timeout: 10000 },
  use: {
    baseURL,
    headless: true,
    serviceWorkers: 'block',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure'
  },
  webServer: {
    cwd: resolve(import.meta.dirname, '..'),
    command: 'bun run build && exec bun e2e/fixtures/serve-app-dist.ts',
    // 開発者の .env に地図の API キーがあっても、CI と同じ未設定時の表示に固定する。
    // 環境名も空にし、このビルドが staging や production の成果物として扱われないようにする。
    env: { VITE_GOOGLE_MAPS_API_KEY: '', CLOUDFLARE_ENV: '' },
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 180000
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }]
})
