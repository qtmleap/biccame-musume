import { expect, type Page, test } from '@playwright/test'
import {
  type AppApiState,
  attachPageErrorGuards,
  EVENT_IDS,
  GROUP_ID,
  installAppApiStub,
  type PageErrorGuards
} from './fixtures/app-api-stub'

const SAPPORO_EVENT = 'さっぽろたん雪まつり限定名刺'
const AKIBA_EVENT = 'アキバたんアクキー配布'
const EVENTS_LIST_FAULT = { method: 'GET', path: '/api/events', status: 500 }

type Journey = { api: AppApiState; guards: PageErrorGuards }
const journeys = new WeakMap<Page, Journey>()

const journeyOf = (page: Page): Journey => {
  const journey = journeys.get(page)
  if (!journey) throw new Error('Journey is not initialized')
  return journey
}

test.beforeEach(async ({ page }, testInfo) => {
  const guards = attachPageErrorGuards(page)
  const preserveServiceWorker = testInfo.titlePath.includes('本番 Service Worker 制御下のオフライン復帰')
  journeys.set(page, { api: await installAppApiStub(page, { preserveServiceWorker }), guards })
})

test.afterEach(async ({ page }) => {
  const { api, guards } = journeyOf(page)
  expect(api.unhandled).toEqual([])
  guards.assertClean()
})

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })

test.describe('デスクトップ', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('初回起動からキャラクターとイベントの詳細まで画面遷移できる', async ({ page }) => {
    await page.goto('/')
    await expect(heading(page, 'ビッカメ娘をもっと身近に、もっと楽しく')).toBeVisible()
    await expect(heading(page, '直近の誕生日')).toBeVisible()
    await expect(heading(page, '開催中・開催予定のイベント')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: AKIBA_EVENT })).toBeVisible()

    const nav = page.getByRole('banner').getByRole('navigation')
    await nav.getByRole('link', { name: 'ビッカメ娘', exact: true }).click()
    await expect(page).toHaveURL(/\/characters$/)
    await expect(heading(page, 'ビッカメ娘一覧')).toBeVisible()
    const sapporo = page.getByRole('link', { name: 'さっぽろたんの詳細を見る' })
    const hiroshima = page.getByRole('link', { name: '広島たんの詳細を見る' })
    await expect(hiroshima).toBeVisible()

    await page.getByRole('radiogroup', { name: '地域で絞り込み' }).getByRole('radio', { name: '北海道' }).click()
    await expect(sapporo).toBeVisible()
    await expect(hiroshima).toHaveCount(0)
    const search = page.getByLabel('名前・別名・店舗名で検索')
    await search.fill('広島')
    await expect(page.getByText('条件に一致するキャラクターが見つかりません。')).toBeVisible()
    await search.fill('札幌')
    await expect(page.getByText(/^1件 \/ 全\d+件$/)).toBeVisible()

    await sapporo.click()
    await expect(page).toHaveURL(/\/characters\/sapporo$/)
    await expect(page.getByRole('heading', { name: 'さっぽろたん', exact: true, level: 1 })).toBeVisible()
    await expect(heading(page, '店舗情報')).toBeVisible()
    await expect(page.getByRole('link', { name: 'ビックカメラ札幌店', exact: true })).toBeVisible()
    await expect(page.getByText('さっぽろ駅', { exact: true })).toBeVisible()

    await nav.getByRole('link', { name: 'イベント', exact: true }).click()
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await page.getByRole('radio', { name: '一覧' }).click()
    await page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT }).click()
    await expect(page).toHaveURL(new RegExp(`/events/${EVENT_IDS.sapporo}$`))
    await expect(page.getByRole('heading', { name: SAPPORO_EVENT, level: 1 })).toBeVisible()
    await expect(page.getByText('2026年10月10日 〜 2026年10月20日')).toBeVisible()
    await expect(page.getByText('3,000円以上購入')).toBeVisible()
  })

  test('日本語コメントは再読み込み後も残り、500 の後は同じ入力で再投稿できる', async ({ page }) => {
    const { api, guards } = journeyOf(page)
    const first = '雪の結晶が可愛い！また行きます❄️'
    const retried = '再送でも漢字・ｶﾅ・絵文字🍣が残る'
    await page.goto(`/events/${EVENT_IDS.sapporo}`)
    await expect(page.getByText('まだコメントはありません')).toBeVisible()

    const openForm = page.getByRole('main').getByRole('button', { name: 'コメントを投稿する' })
    const dialog = page.getByRole('dialog', { name: 'コメントを投稿' })
    const input = dialog.getByPlaceholder('感想や気になることを書いてみよう')
    const submit = dialog.getByRole('button', { name: 'コメントを投稿する' })
    await openForm.click()
    await expect(submit).toBeDisabled()
    await input.fill(first)
    await submit.click()
    await expect(page.getByText('コメントを投稿しました')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('article').filter({ hasText: first })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('article').filter({ hasText: first })).toBeVisible()

    guards.expectFaults({ method: 'POST', path: `/api/events/${EVENT_IDS.sapporo}/comments`, status: 500 })
    api.failNextCommentPost = true
    await openForm.click()
    await input.fill(retried)
    await submit.click()
    await expect(page.getByText('投稿できませんでした')).toBeVisible()
    // 失敗時はフォームを閉じず、入力した文章も残す。
    await expect(input).toHaveValue(retried)
    await submit.click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('article')).toHaveCount(2)
    await page.reload()
    await expect(page.getByRole('article').first()).toContainText(retried)
    await expect(page.getByRole('article').last()).toContainText(first)
  })

  test('総選挙で投票すると票数が増え、再読み込み後も投票済みになる', async ({ page }) => {
    const { api } = journeyOf(page)
    await page.goto('/ranking')
    await expect(heading(page, '総選挙')).toBeVisible()
    await expect(heading(page, 'さっぽろたん')).toBeVisible()
    const voteButtons = page.getByRole('button', { name: '投票する', exact: true })
    const voted = page.getByRole('button', { name: '本日投票済み', exact: true })
    await expect(voteButtons).toHaveCount(3)

    await voteButtons.filter({ hasText: /^42$/ }).click()
    await expect(page.getByText('投票ありがとうございます！')).toBeVisible()
    await expect(voted).toHaveText('43')
    await expect(voted).toBeDisabled()
    expect([...api.votedToday]).toEqual(['sapporo'])

    await page.reload()
    await expect(voted).toHaveText('43')
    await expect(voted).toBeDisabled()
    await expect(voteButtons).toHaveCount(2)
    expect(api.votes.get('sapporo')).toBe(43)
  })

  test('2 店舗を選ぶと訪問順と参考経路を表示する', async ({ page }) => {
    await page.goto('/route')
    await expect(heading(page, 'ルート計算')).toBeVisible()
    const calculate = page.getByRole('button', { name: '訪問順を計算' })
    await expect(calculate).toBeDisabled()

    const picker = page.getByRole('combobox', { name: '店舗を追加' })
    await picker.click()
    await page.getByRole('option', { name: '広島たん', exact: true }).click()
    await expect(page.getByText('選択中: 1店舗')).toBeVisible()
    await expect(calculate).toBeDisabled()
    await picker.click()
    await page.getByRole('option', { name: '岡山たん', exact: true }).click()
    await expect(page.getByText('選択中: 2店舗')).toBeVisible()
    await expect(calculate).toBeEnabled()

    await calculate.click()
    await expect(heading(page, 'ルート案内')).toBeVisible()
    await expect(page.getByText('AIによる参考経路', { exact: true })).toBeVisible()
    await expect(page.getByText('JR西日本 山陽新幹線')).toBeVisible()
    await expect(page.getByText('40分', { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/^\d+\.\d km$/)).toBeVisible()
    const external = page.getByRole('link', { name: '外部経路検索で確認' })
    await expect(external).toHaveAttribute('href', new RegExp(encodeURIComponent('広島駅')))
    await expect(external).toHaveAttribute('href', new RegExp(encodeURIComponent('岡山駅')))
  })

  test('イベントグループの一覧から詳細と所属イベントへ移動できる', async ({ page }) => {
    await page.goto('/events/groups')
    await page.getByRole('main').getByRole('link', { name: '秋のビッカメ娘スタンプラリー' }).click()
    await expect(page).toHaveURL(new RegExp(`/events/group/${GROUP_ID}$`))
    await expect(page.getByRole('heading', { name: '秋のビッカメ娘スタンプラリー', level: 1 })).toBeVisible()
    await expect(page.getByText('0 / 2', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: new RegExp(`（${AKIBA_EVENT}）の詳細を見る$`) }).click()
    await expect(page.getByRole('heading', { name: AKIBA_EVENT, level: 1 })).toBeVisible()
  })

  test('カレンダーの月を切り替え、日別ドロワーを Escape で閉じられる', async ({ page }) => {
    await page.goto('/calendar')
    await expect(page.getByRole('button', { name: '2026年10月', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('button', { name: '2026年11月', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '11月に移動' })).toHaveAttribute('aria-pressed', 'true')

    const day = page.getByRole('button', { name: /^2026年11月14日/ })
    const drawer = page.getByRole('dialog', { name: '2026年11月14日' })
    await day.click()
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole('link', { name: /八尾たん/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(day).toBeVisible()
  })

  test('地図キーがない場合の案内と 404 からの復帰を表示する', async ({ page }) => {
    await page.goto('/location')
    await expect(page.getByText('現在マップを表示できません。')).toBeVisible()

    await page.goto('/does-not-exist-404')
    await expect(heading(page, '404')).toBeVisible()
    await expect(heading(page, 'ページが見つかりませんでした')).toBeVisible()
    await page.getByRole('link', { name: 'トップページに戻る' }).click()
    await expect(page).toHaveURL(/:15320\/$/)
    await expect(heading(page, 'ビッカメ娘をもっと身近に、もっと楽しく')).toBeVisible()
  })
})

test.describe('モバイル', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('ヘッダーメニューから移動するとメニューが閉じる', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'メニューを開く' }).click()
    const menu = page.getByRole('dialog', { name: 'メニュー' })
    await menu.getByRole('link', { name: 'イベント', exact: true }).click()
    await expect(page).toHaveURL(/\/events$/)
    await expect(menu).toHaveCount(0)
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
  })

  test('イベント一覧の 500 はエラー画面を表示し、ブラウザの再読み込みで復旧する', async ({ page }) => {
    const { api, guards } = journeyOf(page)
    guards.expectFaults(EVENTS_LIST_FAULT)
    guards.expectConsoleErrors(/Request failed with status code 500/)
    api.failNextEventsList = true
    await page.goto('/events')
    await expect(heading(page, 'エラーが発生しました')).toBeVisible()
    await expect(heading(page, 'イベント一覧')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '再読み込み' })).toBeVisible()
    await page.reload()
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
  })

  test('イベント一覧の 500 はエラー画面の再読み込みボタンで復旧する', async ({ page }) => {
    const { api, guards } = journeyOf(page)
    guards.expectFaults(EVENTS_LIST_FAULT)
    guards.expectConsoleErrors(/Request failed with status code 500/)
    api.failNextEventsList = true
    await page.goto('/events')
    await page.getByRole('button', { name: '再読み込み' }).click()
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
    await expect(heading(page, 'エラーが発生しました')).toHaveCount(0)
  })

  test('イベント一覧の 500 はエラー画面からトップページへ戻ると復旧する', async ({ page }) => {
    const { api, guards } = journeyOf(page)
    guards.expectFaults(EVENTS_LIST_FAULT)
    guards.expectConsoleErrors(/Request failed with status code 500/)
    api.failNextEventsList = true
    await page.goto('/events')
    await page.getByRole('link', { name: 'トップページに戻る' }).click()
    await expect(page).toHaveURL(/:15320\/$/)
    // モバイルでは見出しの途中に改行が入り、名前に空白が含まれる。
    await expect(page.getByRole('heading', { name: /^ビッカメ娘を\s*もっと身近に、もっと楽しく$/ })).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
    await expect(heading(page, 'エラーが発生しました')).toHaveCount(0)
  })

  test('イベント一覧の取得中に切断されてもエラー画面を表示し、復帰後の再読み込みボタンで復旧する', async ({
    context,
    page
  }) => {
    const { api, guards } = journeyOf(page)
    // 切断中は、ページビューの記録と、エラー画面で初めて使う字形のフォントの取得も失敗する。
    guards.expectConsoleErrors(
      /ERR_INTERNET_DISCONNECTED \((\/api\/(events|stats)|\/assets\/[^)]+\.woff2?)\)$/,
      /Network Error/
    )
    // 画面と並行して読み込む静的ファイルを待ってから切断し、切断の影響を一覧の取得だけに限定する。
    const assets = Promise.all([
      page.waitForResponse('**/characters.json'),
      page.waitForResponse(/virtual_pwa-register/)
    ])
    await page.route(
      (url) => url.pathname === '/api/events',
      async (route) => {
        await assets
        api.offline = true
        await context.setOffline(true)
        await route.fallback()
      },
      { times: 1 }
    )
    await page.goto('/events')
    const reload = page.getByRole('button', { name: '再読み込み' })
    const errorHeading = heading(page, 'エラーが発生しました')
    await expect(errorHeading).toBeVisible()
    await expect(heading(page, 'イベント一覧')).toHaveCount(0)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)

    // 切断されたままの再試行は、エラー画面に戻るだけで壊れない。
    const retried = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/events'))
    await reload.click()
    await retried
    await expect(errorHeading).toBeVisible()

    api.offline = false
    await context.setOffline(false)
    await reload.click()
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
    await expect(errorHeading).toHaveCount(0)
  })
})

test.describe('本番 Service Worker 制御下のオフライン復帰', () => {
  test.use({ serviceWorkers: 'allow', viewport: { width: 1280, height: 800 } })

  test('Service Worker が制御を開始した後も切断→復帰でイベント一覧を復旧できる', async ({ context, page }) => {
    const { api, guards } = journeyOf(page)
    guards.expectConsoleErrors(
      /ERR_INTERNET_DISCONNECTED \((\/api\/(events|stats)|\/assets\/[^)]+\.woff2?)\)$/,
      /Network Error/
    )

    await page.goto('/')
    await expect(heading(page, 'ビッカメ娘をもっと身近に、もっと楽しく')).toBeVisible()
    // 本番 sw.js の登録・アクティブ化を待つ。次のナビゲーションから controller がページを制御する。
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          if (!('serviceWorker' in navigator)) return false
          const reg = await navigator.serviceWorker.ready
          return Boolean(reg.active)
        })
      )
      .toBe(true)

    const charactersLoaded = page.waitForResponse('**/characters.json')
    await page.route(
      (url) => url.pathname === '/api/events',
      async (route) => {
        await charactersLoaded
        api.offline = true
        await context.setOffline(true)
        await route.fallback()
      },
      { times: 1 }
    )
    await page.goto('/events')
    const errorHeading = heading(page, 'エラーが発生しました')
    await expect(errorHeading).toBeVisible()
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)

    api.offline = false
    await context.setOffline(false)
    await page.getByRole('button', { name: '再読み込み' }).click()
    await expect(heading(page, 'イベント一覧')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
  })
})
