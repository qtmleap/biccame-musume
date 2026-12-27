import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const capturesCandidates = process.env.A15_CANDIDATES === '1'
// 承認済み画像が無い間は比較対象が存在せず必ず失敗するので、候補の撮影時か承認後だけ画面比較を含める。
const runsVisualCheck = capturesCandidates || existsSync(resolve(import.meta.dirname, 'e2e/approved'))
// Dedicated component harnesses have their own entrypoint/config; never discover them against the app.
export default defineConfig({
  testDir: './e2e',
  testMatch: [
    'routes.test.ts',
    'sticky-check.spec.ts',
    'local-auth.spec.ts',
    'frontend-core-journey.spec.ts',
    ...(runsVisualCheck ? ['visual-check.spec.ts'] : [])
  ],
  timeout: 30000,
  retries: 0,
  workers: 1,
  updateSnapshots: 'none',
  snapshotPathTemplate: capturesCandidates
    ? '{testDir}/../.cache/a15/candidates/{arg}{ext}'
    : '{testDir}/approved/{arg}{ext}',
  expect: { timeout: 10000, toHaveScreenshot: { animations: 'disabled', maxDiffPixels: 0 } },
  use: {
    baseURL: 'http://127.0.0.1:15300',
    headless: true,
    serviceWorkers: 'block',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    contextOptions: { reducedMotion: 'reduce' },
    deviceScaleFactor: 1
  },
  webServer: [
    {
      command:
        'env -u CLOUDFLARE_ENV CLOUDFLARE_VITE_FORCE_LOCAL=true E2E=1 bun vite --config e2e/local/vite.config.ts',
      url: 'http://127.0.0.1:15300/e2e/local/index.html',
      reuseExistingServer: false,
      timeout: 120000
    },
    {
      command:
        'bunx wrangler dev --local --config e2e/local/wrangler.toml --persist-to .cache/a15/state --port 15301 --ip 127.0.0.1',
      url: 'http://127.0.0.1:15301/health',
      reuseExistingServer: false,
      timeout: 120000
    }
  ],
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }]
})
