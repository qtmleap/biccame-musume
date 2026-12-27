import { expect, type Page, test } from '@playwright/test'
import {
  attachErrorGuards,
  clearAuthenticatedFirebaseUser,
  EVENT_BADGE_NAME,
  EVENT_ID,
  EVENT_TITLE,
  FIREBASE_AUTH_USER_KEY,
  installUserApi,
  STORE_BADGE_NAME,
  seedAuthenticatedFirebaseUser
} from './fixtures/auth-admin-api'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } })

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1 })

const cardLink = (page: Page) => page.getByRole('link', { name: 'さっぽろたんの詳細を見る' })

test('guest_is_redirected_away_from_protected_routes', async ({ page }) => {
  const guards = attachErrorGuards(page)
  await installUserApi(page)

  for (const path of ['/me', '/me/favorites', '/badges']) {
    await page.goto(path)
    await expect(page).toHaveURL('/')
    await expect(heading(page, 'マイページ')).toHaveCount(0)
    await expect(heading(page, 'バッジコレクション')).toHaveCount(0)
  }
  guards.assertClean()
})

test('signed_in_activity_persists_across_reload_and_my_pages', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const store = await installUserApi(page)
  await seedAuthenticatedFirebaseUser(page)

  await page.goto('/characters/sapporo')
  const favorite = page.getByRole('button', { name: 'お気に入り登録' })
  await expect(favorite).toHaveAttribute('aria-pressed', 'false')
  await favorite.click()
  await expect(page.getByRole('button', { name: 'お気に入り解除' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '訪問済みにする' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'はい' }).click()
  await expect(page.getByRole('button', { name: '訪問済み（解除不可）' })).toBeDisabled()

  await page.reload()
  await expect(page.getByRole('button', { name: 'お気に入り解除' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: '訪問済み（解除不可）' })).toHaveAttribute('aria-pressed', 'true')

  await page.goto(`/events/${EVENT_ID}`)
  await expect(heading(page, EVENT_TITLE)).toBeVisible()
  await page.getByRole('button', { name: '気になる登録をする' }).click()
  await expect(page.getByRole('button', { name: '気になるを解除する' })).toHaveText('1')
  await page.getByRole('button', { name: '達成報告をする' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'はい' }).click()
  await expect(page.getByRole('button', { name: '達成済み（解除不可）' })).toBeDisabled()

  await page.reload()
  await expect(page.getByRole('button', { name: '気になるを解除する' })).toHaveText('1')
  await expect(page.getByRole('button', { name: '達成済み（解除不可）' })).toHaveAttribute('aria-pressed', 'true')
  expect([...store.favorites, ...store.stores]).toEqual(['sapporo', 'sapporo'])
  expect([...store.interested, ...store.completed]).toEqual([EVENT_ID, EVENT_ID])

  // 取得済みの活動データを保ったまま、画面内のリンクで移動する。
  const openMyPage = () => page.getByRole('navigation').getByRole('link', { name: 'マイページ' }).first().click()
  await openMyPage()
  await expect(heading(page, 'マイページ')).toBeVisible()
  await expect(cardLink(page)).toHaveCount(2)
  await expect(page.getByRole('heading', { name: EVENT_TITLE })).toHaveCount(2)

  for (const [path, title, item] of [
    ['/me/visited', '訪れた店舗', cardLink(page)],
    ['/me/favorites', '推しのビッカメ娘', cardLink(page)],
    ['/me/interested', '気になるイベント', page.getByRole('heading', { name: EVENT_TITLE })],
    ['/me/completed', '達成したイベント', page.getByRole('heading', { name: EVENT_TITLE })]
  ] as const) {
    await page.locator(`main a[href="${path}"]`).click()
    await expect(page).toHaveURL(path)
    await expect(heading(page, title)).toBeVisible()
    await expect(item).toHaveCount(1)
    await openMyPage()
    await expect(page).toHaveURL('/me')
  }

  await page.locator('header').getByRole('link', { name: 'バッジ' }).click()
  await expect(heading(page, 'バッジコレクション')).toBeVisible()
  await expect(page.getByText('2個', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `${STORE_BADGE_NAME} の詳細を見る`, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `${EVENT_BADGE_NAME} の詳細を見る` })).toBeVisible()
  guards.assertClean()
})

test('logout_clears_the_session_and_restores_route_guards', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const store = await installUserApi(page)
  await seedAuthenticatedFirebaseUser(page)

  await page.goto('/me')
  await expect(heading(page, 'マイページ')).toBeVisible()
  expect(store.session).toBe(true)

  const logout = page.getByRole('button', { name: 'ログアウト', exact: true }).and(page.locator('main button'))
  await logout.click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(dialog).toHaveCount(0)
  expect(store.session).toBe(true)

  await logout.click()
  await dialog.getByRole('button', { name: 'ログアウトする' }).click()
  await expect(page).toHaveURL('/')
  await expect.poll(() => store.session).toBe(false)
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), FIREBASE_AUTH_USER_KEY)).toBeNull()

  await page.goto('/me')
  await expect(page).toHaveURL('/')
  guards.assertClean()
})

test('discarded_local_credentials_lock_the_my_page_again', async ({ page }) => {
  const guards = attachErrorGuards(page)
  await installUserApi(page)
  await seedAuthenticatedFirebaseUser(page)

  await page.goto('/me')
  await expect(heading(page, 'マイページ')).toBeVisible()
  await clearAuthenticatedFirebaseUser(page)
  await page.reload()
  await expect(page).toHaveURL('/')
  await expect(heading(page, 'マイページ')).toHaveCount(0)
  guards.assertClean()
})

test('direct_load_of_a_my_page_list_shows_stored_activity', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const store = await installUserApi(page)
  store.stores.add('sapporo')
  await seedAuthenticatedFirebaseUser(page)

  await page.goto('/me/visited')
  await expect(heading(page, '訪れた店舗')).toBeVisible()
  await expect(cardLink(page)).toHaveCount(1)
  guards.assertClean()
})
