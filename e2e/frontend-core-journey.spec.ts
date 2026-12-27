import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'
import { assertHealthyScreen } from './regression/guards'
import { events } from './visual-typography/fixtures'

// e2e/local のハーネスは独自の index.html と main.tsx を持つため、viewport meta と ThemeProvider を検証できない。
// このspecは本番の workers/web/index.html と main.tsx を専用の Vite で配信し、API だけを差し替える。
const repoRoot = resolve(import.meta.dirname, '..')
const webRoot = resolve(repoRoot, 'workers/web')

const startApp = () =>
  createServer({
    configFile: false,
    // .env は読まない
    envDir: false,
    root: webRoot,
    cacheDir: resolve(repoRoot, '.cache/frontend-core-journey/vite'),
    logLevel: 'error',
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'pwa-register-stub',
        resolveId: (id) => (id === 'virtual:pwa-register' ? '\0pwa-register' : undefined),
        load: (id) => (id === '\0pwa-register' ? 'export const registerSW = () => async () => {}' : undefined)
      }
    ],
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        { find: '@/lib/firebase', replacement: resolve(repoRoot, 'e2e/local/firebase.ts') },
        { find: '@', replacement: resolve(webRoot, 'src/app') }
      ]
    },
    define: {
      global: 'globalThis',
      'import.meta.env.DEV': 'false',
      __AUTH_DOMAIN__: JSON.stringify('localhost'),
      __APP_VERSION__: JSON.stringify('fixture'),
      __GIT_HASH__: JSON.stringify('journey'),
      __BUILD_AT__: JSON.stringify('2026-10-02T00:00:00Z')
    },
    optimizeDeps: { entries: ['index.html', 'src/app/routes/**/*.tsx'] },
    server: {
      host: '127.0.0.1',
      port: 0,
      hmr: false,
      watch: null,
      fs: { allow: [repoRoot, realpathSync(resolve(repoRoot, 'node_modules'))] }
    }
  })

const appTest = test.extend<object, { appOrigin: string }>({
  appOrigin: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright の fixture は分割代入の第1引数が必須
    async ({}, provide) => {
      const server = await startApp()
      await server.listen()
      const address = server.httpServer?.address()
      if (!address || typeof address === 'string') throw new Error('Missing Vite server address')
      await provide(`http://127.0.0.1:${address.port}`)
      await server.close()
    },
    { scope: 'worker', timeout: 120000 }
  ],
  baseURL: async ({ appOrigin }, provide) => provide(appOrigin)
})

appTest.use({ serviceWorkers: 'block', locale: 'ja-JP', timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' })
// 初回は Vite の依存最適化が走るため長めに取る
appTest.setTimeout(120000)

const stubNetwork = async (page: Page) => {
  await page.clock.setFixedTime(Date.parse('2026-10-02T00:00:00Z'))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return route.abort()
    if (url.pathname === '/api/events') return route.fulfill({ json: events })
    if (url.pathname === '/api/events/stats') return route.fulfill({ json: {} })
    if (url.pathname === '/api/event-groups') return route.fulfill({ json: [] })
    if (url.pathname === '/api/votes') return route.fulfill({ json: [{ key: 'abeno', count: 42 }] })
    if (url.pathname === '/api/stats')
      return route.fulfill({ json: route.request().method() === 'POST' ? { success: true } : { today: 0, total: 0 } })
    if (url.pathname === '/cdn-cgi/access/get-identity')
      return route.fulfill({ status: 401, json: { message: 'No local admin identity' } })
    if (url.pathname.startsWith('/api/'))
      return route.fulfill({ status: 503, json: { message: 'Unstubbed API blocked by local test' } })
    return route.continue()
  })
}

const collectPageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${new URL(page.url()).pathname}: ${error.message}`))
  return errors
}

const journey = [
  ['/', '開催中・開催予定のイベント', 'heading'],
  ['/characters', 'ビッカメ娘一覧', 'heading'],
  ['/characters/abeno', 'あべのたん', 'text'],
  ['/events', 'イベント一覧', 'heading'],
  ['/calendar', '2026年10月', 'button'],
  ['/ranking', '総選挙', 'heading'],
  ['/route', 'ルート計算', 'heading']
] as const

appTest('first launch and core navigation stay healthy', async ({ page }) => {
  await stubNetwork(page)
  const errors = collectPageErrors(page)
  for (const [path, label, role] of journey)
    await appTest.step(path, async () => {
      expect((await page.goto(path))?.status()).toBe(200)
      await assertHealthyScreen(page, label, role)
      const viewport = await page.locator('meta[name="viewport"]').getAttribute('content')
      expect(viewport).toContain('width=device-width')
      expect(viewport).not.toMatch(/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0+)?(?![\d.])/i)
      await expect(page.locator('main')).toHaveCount(1)
      await expect(page.locator('a button, button a')).toHaveCount(0)
    })
  expect(errors).toEqual([])
})

const themeToggle = (page: Page) => page.getByRole('banner').getByRole('button', { name: /モードに切り替え$/ })

const expectTheme = async (page: Page, dark: boolean) => {
  const html = page.locator('html')
  await (dark ? expect(html).toContainClass('dark') : expect(html).not.toContainClass('dark'))
  await expect(themeToggle(page)).toHaveAccessibleName(dark ? 'ライトモードに切り替え' : 'ダークモードに切り替え')
}

// OS がダークの system 設定は、生の 'system' と比較する実装だと初回クリックが空振りする。
for (const { colorScheme, width } of [
  { colorScheme: 'light', width: 1280 },
  { colorScheme: 'dark', width: 375 }
] as const)
  appTest(`theme toggles on first click and persists (system ${colorScheme}, ${width}px)`, async ({ page }) => {
    await stubNetwork(page)
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height: 800 })
    const errors = collectPageErrors(page)
    const initiallyDark = colorScheme === 'dark'
    await page.goto('/')
    await expectTheme(page, initiallyDark)

    await themeToggle(page).click()
    await expectTheme(page, !initiallyDark)
    await page.reload()
    await expectTheme(page, !initiallyDark)

    await themeToggle(page).click()
    await expectTheme(page, initiallyDark)
    await page.reload()
    await expectTheme(page, initiallyDark)
    expect(errors).toEqual([])
  })

for (const { layout, width, dayName } of [
  { layout: 'grid', width: 1280, dayName: /^2026年10月\d+日.*イベント\d+件/ },
  { layout: 'list', width: 375, dayName: /^10月\d+日のイベントを開く$/ }
])
  appTest(`calendar day drawer closes by either button and Escape (${layout})`, async ({ page }) => {
    await stubNetwork(page)
    await page.setViewportSize({ width, height: 800 })
    const errors = collectPageErrors(page)
    await page.goto('/calendar')
    const day = page.getByRole('button', { name: dayName }).first()
    const dialog = page.getByRole('dialog')

    // ヘッダーの × と下部の「閉じる」、Escape の3経路すべてで閉じられること
    for (const dismiss of [
      () => dialog.getByLabel('閉じる', { exact: true }).click(),
      () => dialog.getByText('閉じる', { exact: true }).click(),
      () => page.keyboard.press('Escape')
    ]) {
      await day.click()
      await expect(dialog).toBeVisible()
      await expect(dialog).toHaveAccessibleName(/^2026年10月\d+日$/)
      await dismiss()
      await expect(dialog).toBeHidden()
    }
    expect(errors).toEqual([])
  })
