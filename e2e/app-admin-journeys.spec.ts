import { expect, type Page, test } from '@playwright/test'
import {
  attachErrorGuards,
  COMMENT_BODY,
  EVENT_TITLE,
  installAdminApi,
  WEBHOOK_POST_ID,
  WEBHOOK_POST_TEXT
} from './fixtures/auth-admin-api'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } })

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })

/** 見出しを持つイベントカード（操作ボタンを含む直近の祖先）。 */
const eventCard = (page: Page, title: string) => heading(page, title).locator('xpath=ancestor::div[.//button][1]')

test('access_gate_blocks_an_unauthorized_visitor', async ({ page }) => {
  const guards = attachErrorGuards(page)
  guards.expectFaults({ method: 'GET', path: '/cdn-cgi/access/get-identity', status: 401, count: 3 })
  await installAdminApi(page, { authorized: false })

  for (const path of ['/admin', '/admin/events', '/admin/comments']) {
    await page.goto(path)
    await expect(heading(page, '認証が必要です')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cloudflare Access でログイン' })).toBeVisible()
    await expect(heading(page, '管理画面')).toHaveCount(0)
    await expect(page.getByText(EVENT_TITLE)).toHaveCount(0)
    await expect(page.getByText(COMMENT_BODY)).toHaveCount(0)
  }
  guards.assertClean()
})

test('access_gate_shows_the_dashboard_and_navigation', async ({ page }) => {
  const guards = attachErrorGuards(page)
  await installAdminApi(page, { authorized: true })

  await page.goto('/admin')
  await expect(heading(page, '管理画面')).toBeVisible()
  for (const path of ['events', 'comments', 'bot', 'webhooks']) {
    await expect(page.locator(`main a[href="/admin/${path}"]`)).toBeVisible()
  }
  await page.locator('main a[href="/admin/events"]').click()
  await expect(page).toHaveURL('/admin/events')
  await expect(heading(page, 'イベント管理')).toBeVisible()
  await expect(heading(page, EVENT_TITLE)).toBeVisible()
  guards.assertClean()
})

test('admin_creates_edits_and_deletes_an_event', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const api = await installAdminApi(page, { authorized: true })
  const created = 'E2E新規アクキー配布'
  const updated = 'E2E新規アクキー配布（改訂）'

  await page.goto('/admin/events')
  await page.getByRole('link', { name: '新規作成', exact: true }).click()
  await expect(page).toHaveURL('/admin/events/new')
  const confirm = page.getByRole('button', { name: '確認する' })
  await confirm.click()
  await expect(page.getByText('イベント名は必須です')).toBeVisible()
  await expect(page.getByText('最低 1 つの店舗を選択してください')).toBeVisible()
  await expect(page.getByRole('button', { name: '登録する' })).toHaveCount(0)
  expect(api.events).toHaveLength(1)

  await page.getByLabel('イベント名', { exact: true }).fill(created)
  await page.locator('#start-date').fill('2026-10-02')
  await page.getByRole('combobox', { name: 'イベント種別' }).click()
  await page.getByRole('option', { name: '限定名刺' }).click()
  await page
    .getByRole('group', { name: /開催・配布店舗/ })
    .getByRole('checkbox', { name: /札幌/ })
    .check()
  await page.getByRole('button', { name: '全員配布' }).click()
  await page.getByRole('button', { name: '告知', exact: true }).click()
  await page.getByPlaceholder('https://twitter.com/...').fill('https://example.com/e2e-created')
  await confirm.click()
  await page.getByRole('button', { name: '登録する' }).click()
  await expect(page).toHaveURL('/admin/events')
  await expect(heading(page, created)).toBeVisible()
  expect(api.events.map((event) => event.title)).toEqual([EVENT_TITLE, created])

  await eventCard(page, created).getByRole('link', { name: '編集', exact: true }).click()
  const title = page.getByLabel('イベント名', { exact: true })
  await expect(title).toHaveValue(created)
  await title.fill(updated)
  await confirm.click()
  await page.getByRole('button', { name: '更新する' }).click()
  await expect(page).toHaveURL('/admin/events')
  await expect(heading(page, updated)).toBeVisible()
  await expect(heading(page, created)).toHaveCount(0)
  await page.reload()
  await expect(heading(page, updated)).toBeVisible()

  const dialog = page.getByRole('alertdialog')
  const openDelete = () => eventCard(page, updated).getByRole('button', { name: '削除', exact: true }).click()
  await openDelete()
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(dialog).toHaveCount(0)
  expect(api.events).toHaveLength(2)

  const createdEvent = api.events.find((event) => event.title === updated)
  expect(createdEvent).toBeDefined()
  if (!createdEvent) throw new Error('created event missing')
  guards.expectFaults({ method: 'DELETE', path: `/api/events/${createdEvent.uuid}`, status: 500 })
  api.failNextDelete = true
  await openDelete()
  await dialog.getByRole('button', { name: '削除する' }).click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '削除に失敗しました' })).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(heading(page, updated)).toBeVisible()

  await openDelete()
  await dialog.getByRole('button', { name: '削除する' }).click()
  // 開いたままのダイアログは背後を aria-hidden にするため、閉じてから一覧から消えたことを確かめる。
  await expect(dialog).toHaveCount(0)
  await expect(heading(page, updated)).toHaveCount(0)
  await expect(heading(page, EVENT_TITLE)).toBeVisible()
  expect(api.events.map((event) => event.title)).toEqual([EVENT_TITLE])
  guards.assertClean()
})

test('admin_bot_settings_validate_save_persist_and_report_failure', async ({ page }) => {
  const guards = attachErrorGuards(page)
  guards.expectFaults({ method: 'POST', path: '/api/admin/bot/configuration', status: 503 })
  const api = await installAdminApi(page, { authorized: true })

  await page.goto('/admin/bot')
  const threshold = page.getByRole('textbox', { name: 'イベント判定の登録閾値（%）' })
  const savedThreshold = page.locator('dl > div').filter({ hasText: 'イベント判定の登録閾値' })
  const edit = page.getByRole('button', { name: '編集', exact: true })
  const save = page.getByRole('button', { name: '保存', exact: true })
  // 初期表示は読み取り専用で、「編集」を押すまで入力欄と保存ボタンを出さない。
  await expect(savedThreshold).toContainText('90%')
  await expect(threshold).toHaveCount(0)
  await expect(save).toHaveCount(0)
  await edit.click()
  await expect(edit).toHaveCount(0)
  await expect(threshold).toHaveValue('90')
  await expect(save).toBeDisabled()
  await threshold.fill('150')
  await expect(page.getByRole('alert')).toHaveText('0.1〜100の数値（小数1桁まで）で入力してください。')
  await expect(threshold).toHaveAttribute('aria-invalid', 'true')
  await expect(save).toBeDisabled()
  expect(api.configurationRequests).toEqual([])

  await threshold.fill('85')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await save.click()
  await expect(page.getByText('保存しました')).toBeVisible()
  // 実 API の保存は PUT ではなく POST。
  expect(api.configurationRequests).toHaveLength(1)
  expect(api.configurationRequests[0]).toMatchObject({
    method: 'POST',
    body: { model: 'clef', thresholds: { eventThreshold: 0.85, ignoreThreshold: 0.5, choiceThreshold: 0.9 } }
  })
  // 保存に成功すると、保存した値の読み取り専用表示に戻る。
  await expect(edit).toBeVisible()
  await expect(threshold).toHaveCount(0)
  await expect(savedThreshold).toContainText('85%')
  await page.reload()
  await expect(savedThreshold).toContainText('85%')

  api.failNextSave = true
  await edit.click()
  await expect(threshold).toHaveValue('85')
  await threshold.fill('80')
  await save.click()
  await expect(page.getByText('保存できませんでした')).toBeVisible()
  await expect(threshold).toHaveValue('80')
  await expect(save).toBeEnabled()
  await page.reload()
  await expect(savedThreshold).toContainText('85%')
  guards.assertClean()
})

test('admin_reviews_a_webhook_and_cancels_the_destructive_action', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const api = await installAdminApi(page, { authorized: true })

  await page.goto('/admin/webhooks')
  await expect(heading(page, 'Webhook 受信履歴')).toBeVisible()
  await page.getByRole('link', { name: /の判定詳細$/ }).click()
  await expect(page).toHaveURL(`/admin/webhooks/${WEBHOOK_POST_ID}`)
  await expect(heading(page, 'Webhook 受信詳細')).toBeVisible()
  await expect(page.getByText(WEBHOOK_POST_TEXT)).toBeVisible()

  const reject = page.getByRole('button', { name: '対象外にする' })
  await reject.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('この投稿を対象外にしますか？')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(reject).toBeEnabled()
  expect(api.webhookMutations).toEqual([])
  guards.assertClean()
})

test('admin_soft_deletes_a_comment_and_can_still_review_it', async ({ page }) => {
  const guards = attachErrorGuards(page)
  const api = await installAdminApi(page, { authorized: true })

  await page.goto('/admin/comments')
  const comment = page.getByRole('article').filter({ hasText: COMMENT_BODY })
  await expect(comment).toBeVisible()
  const remove = page.getByRole('button', { name: 'コメントを削除する' })
  const dialog = page.getByRole('alertdialog')
  await remove.click()
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(dialog).toHaveCount(0)
  expect(api.comments[0]?.deletedAt).toBeNull()

  await remove.click()
  await dialog.getByRole('button', { name: '削除する' }).click()
  await expect(page.getByText('コメントを削除しました')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(comment).toHaveCount(0)

  const includeDeleted = page.getByRole('checkbox', { name: '削除済みも表示' })
  await includeDeleted.click()
  await expect(comment).toContainText('削除済み')
  await expect(remove).toHaveCount(0)
  await includeDeleted.click()
  await expect(comment).toHaveCount(0)
  guards.assertClean()
})
