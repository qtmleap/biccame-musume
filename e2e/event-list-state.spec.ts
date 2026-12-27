import { expect, type Page, test } from '@playwright/test'
import { validatedEvents } from './fixtures/validated-events'

const events = validatedEvents(
  Array.from({ length: 13 }, (_, i) => ({
    uuid: `550e8400-e29b-41d4-a716-${String(i).padStart(12, '0')}`,
    category: 'ackey',
    title: `イベント${i + 1}`,
    stores: ['sapporo'],
    characterIds: ['sapporo'],
    startDate: '2026-10-01T00:00:00.000Z',
    endDate: '2099-12-31T00:00:00.000Z',
    isVerified: true,
    isPreliminary: false,
    conditions: [],
    status: 'ongoing',
    daysUntil: 0,
    interestedCount: 0,
    completedCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }))
)
const characters = [
  {
    id: 'sapporo',
    prefecture: '北海道',
    character: { name: '札幌娘', description: 'テスト用の娘', images: ['fixture.png'], is_biccame_musume: true },
    store: { name: '札幌店', access: [] }
  }
]
// 画面が実際に表示しているページ。harness の「所有ページ」は URL の page を表す。
const currentPage = (page: Page) => page.getByRole('navigation').locator('[aria-current="page"]')
test.beforeEach(async ({ page }) => {
  // 既定で「開始から1か月以上のイベントを非表示」なので、日付を固定して fixture が常に一覧に出るようにする。
  await page.clock.setFixedTime(new Date('2026-10-03T03:00:00Z'))
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('event-view-mode', JSON.stringify('grid'))
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://127.0.0.1:15308') return route.abort()
    if (url.pathname === '/api/events') return route.fulfill({ json: events })
    if (url.pathname === '/api/event-groups') return route.fulfill({ json: [] })
    // この harness の root には public/characters.json が無い(404 で一覧が描画されない)ので、最小の娘一覧を返す。
    if (url.pathname === '/characters.json') return route.fulfill({ json: characters })
    if (url.pathname.startsWith('/api/')) return route.abort()
    return route.continue()
  })
})
test('shrinking_results_clamps_page', async ({ page }) => {
  await page.goto(`/e2e/event-state/index.html?path=/grid&events=${encodeURIComponent(JSON.stringify(events))}`)
  await expect(page.getByText('全 13 件中 13–13 件を表示')).toBeVisible()
  await page.getByRole('button', { name: '13件から12件へ' }).click()
  await expect(page.getByText('全 12 件中 1–12 件を表示')).toBeVisible()
  await expect(page.getByLabel('グリッド所有ページ')).toHaveText('1')
  await expect(page.getByText('13–12', { exact: false })).toHaveCount(0)
})
test('events_owner_page_clamps_when_refetch_shrinks', async ({ page }) => {
  await page.goto('/e2e/event-state/index.html')
  await expect(page.getByText('全 13 件中 1–12 件を表示')).toBeVisible()
  await page.getByRole('link', { name: '2', exact: true }).click()
  await page.route('**/api/events', (route) => route.fulfill({ json: events.slice(0, 12) }))
  await page.getByRole('button', { name: '一覧再取得' }).click()
  await expect(page.getByText('全 12 件中 1–12 件を表示')).toBeVisible()
  // 1 ページに収まるのでページ送りは消える。
  await expect(page.getByRole('navigation')).toHaveCount(0)
  // 表示だけを丸め、URL の page は開いたときのまま残す。
  await expect(page.getByLabel('所有ページ', { exact: true })).toHaveText('2')
})
for (const mode of ['grid', 'gantt'])
  test(`filtered_empty_state_offers_reset_${mode}`, async ({ page }) => {
    await page.addInitScript((viewMode) => localStorage.setItem('event-view-mode', JSON.stringify(viewMode)), mode)
    await page.goto('/e2e/event-state/index.html?path=/events/?store=abeno')
    await expect(page.getByText('条件に一致するイベントはありません')).toBeVisible()
    await page.getByRole('button', { name: '条件を解除', exact: true }).click()
    await expect(page.getByText('条件に一致するイベントはありません')).toHaveCount(0)
    await expect(page.getByText('イベント1', { exact: true }).first()).toBeVisible()
  })

const manyEvents = [
  ...events,
  ...Array.from({ length: 47 }, (_, i) => ({
    ...events[0],
    uuid: `550e8400-e29b-41d4-a716-${String(i + 13).padStart(12, '0')}`,
    title: `イベント${i + 14}`,
    category: 'other'
  }))
]

test('filter_change_resets_page_before_clamping', async ({ page }) => {
  await page.route('**/api/events', (route) => route.fulfill({ json: manyEvents }))
  await page.goto('/e2e/event-state/index.html')
  await expect(page.getByText('全 60 件中 1–12 件を表示')).toBeVisible()
  await page.getByRole('link', { name: '5', exact: true }).click()
  await expect(page.getByLabel('所有ページ', { exact: true })).toHaveText('5')
  await page.getByRole('button', { name: 'イベントを絞り込む', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'フィルター', exact: true })
    .getByRole('checkbox', { name: 'その他', exact: true })
    .click()
  await page.getByRole('button', { name: '適用', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('全 13 件中 1–12 件を表示')).toBeVisible()
  await expect(currentPage(page)).toHaveText('1')
  // 条件の変更は画面内だけで 1 ページ目に戻し、URL の page は書き換えない。
  await expect(page.getByLabel('所有ページ', { exact: true })).toHaveText('5')
})

test('refetch_only_clamps_page_to_last_remaining_page', async ({ page }) => {
  await page.route('**/api/events', (route) => route.fulfill({ json: manyEvents }))
  await page.goto('/e2e/event-state/index.html')
  await expect(page.getByText('全 60 件中 1–12 件を表示')).toBeVisible()
  await page.getByRole('link', { name: '5', exact: true }).click()
  await expect(page.getByLabel('所有ページ', { exact: true })).toHaveText('5')
  await page.route('**/api/events', (route) => route.fulfill({ json: events }))
  await page.getByRole('button', { name: '一覧再取得' }).click()
  await expect(page.getByText('全 13 件中 13–13 件を表示')).toBeVisible()
  await expect(currentPage(page)).toHaveText('2')
  await expect(page.getByLabel('所有ページ', { exact: true })).toHaveText('5')
})
