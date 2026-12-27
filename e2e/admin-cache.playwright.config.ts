import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:15329'

/** 実アプリの管理画面で、再訪・再読み込み時に古いキャッシュを見せないことを検証する。API は各 spec が差し替える。 */
export default defineConfig({
  testDir: '.',
  testMatch: ['admin-management-cache.spec.ts', 'admin-twitter-status.spec.ts'],
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  expect: { timeout: 10000 },
  use: { baseURL, serviceWorkers: 'block', locale: 'ja-JP', timezoneId: 'Asia/Tokyo', trace: 'retain-on-failure' },
  webServer: {
    cwd: resolve(import.meta.dirname, '..'),
    command:
      'CLOUDFLARE_VITE_FORCE_LOCAL=true bunx vite --config workers/web/vite.config.ts --host 127.0.0.1 --port 15329 --strictPort',
    env: { VITE_GOOGLE_MAPS_API_KEY: '' },
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 120000
  }
})
