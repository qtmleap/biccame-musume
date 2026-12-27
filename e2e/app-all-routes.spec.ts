import { expect, type Page, test } from '@playwright/test'
import {
  ADMIN_BADGE_NAME,
  ADMIN_GROUP_ID,
  ADMIN_GROUP_TITLE,
  ADMIN_RANKER_NAME,
  ADMIN_USER_NAME,
  installAllAdminRoutesApi,
  TWITTER_NAME
} from './fixtures/all-routes-api'
import { attachPageErrorGuards, EVENT_IDS, GROUP_ID, installAppApiStub } from './fixtures/app-api-stub'
import {
  COMMENT_BODY,
  EVENT_ID,
  EVENT_TITLE,
  installUserApi,
  STORE_BADGE_NAME,
  seedAuthenticatedFirebaseUser,
  WEBHOOK_POST_ID,
  WEBHOOK_POST_TEXT
} from './fixtures/auth-admin-api'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } })

const SAPPORO_EVENT = 'さっぽろたん雪まつり限定名刺'
const GROUP_TITLE = '秋のビッカメ娘スタンプラリー'

type RouteCase = {
  path: string
  /** リダイレクトされるルートだけ指定する。 */
  finalPath?: string
  /** データまで描画されたことを示す要素を確かめる。 */
  rendered: (page: Page) => Promise<void>
}

const heading = (page: Page, name: string, level?: number) =>
  page.getByRole('heading', { name, exact: true, ...(level ? { level } : {}) })

const titled = (page: Page, name: string) => expect(heading(page, name, 1)).toBeVisible()

const link = (page: Page, name: string | RegExp) => page.getByRole('link', { name }).first()

const text = (page: Page, value: string) => page.getByText(value).first()

/** 404 や ErrorFallback、空白ではなく、そのルートの本文が出ていることを確かめる。 */
const expectRoute = async (page: Page, { path, finalPath, rendered }: RouteCase) => {
  await page.goto(path)
  await rendered(page)
  await expect(page).toHaveURL(finalPath ? finalPath : path)
  await expect(heading(page, 'ページが見つかりませんでした')).toHaveCount(0)
  await expect(heading(page, 'エラーが発生しました')).toHaveCount(0)
}

const PUBLIC_ROUTES: RouteCase[] = [
  {
    path: '/',
    rendered: async (page) => {
      await titled(page, 'ビッカメ娘をもっと身近に、もっと楽しく')
      await expect(page.getByRole('main').getByRole('link', { name: SAPPORO_EVENT })).toBeVisible()
    }
  },
  { path: '/about', rendered: (page) => titled(page, '当ウェブサイトについて') },
  { path: '/contact', rendered: (page) => titled(page, 'お問い合わせ') },
  {
    path: '/characters',
    rendered: async (page) => {
      await titled(page, 'ビッカメ娘一覧')
      await expect(link(page, 'さっぽろたんの詳細を見る')).toBeVisible()
    }
  },
  { path: '/characters/sapporo', rendered: (page) => titled(page, 'さっぽろたん') },
  {
    path: '/events',
    rendered: async (page) => {
      await titled(page, 'イベント一覧')
      await expect(text(page, SAPPORO_EVENT)).toBeVisible()
    }
  },
  { path: `/events/${EVENT_IDS.sapporo}`, rendered: (page) => titled(page, SAPPORO_EVENT) },
  {
    path: '/events/groups',
    rendered: async (page) => {
      await titled(page, 'イベントグループ一覧')
      await expect(link(page, GROUP_TITLE)).toBeVisible()
    }
  },
  { path: `/events/group/${GROUP_ID}`, rendered: (page) => titled(page, GROUP_TITLE) },
  {
    path: '/calendar',
    // カレンダーには見出しがないため、固定時刻の月と月送りで判定する。
    rendered: async (page) => {
      await expect(page.getByRole('button', { name: '2026年10月', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '次の月' })).toBeVisible()
    }
  },
  {
    path: '/ranking',
    rendered: async (page) => {
      await titled(page, '総選挙')
      await expect(heading(page, 'さっぽろたん')).toBeVisible()
    }
  },
  {
    path: '/route',
    rendered: async (page) => {
      await titled(page, 'ルート計算')
      await expect(page.getByRole('combobox', { name: '店舗を追加' })).toBeVisible()
    }
  },
  {
    path: '/location',
    rendered: (page) => expect(page.getByText('現在マップを表示できません。')).toBeVisible()
  }
]

/** 直接表示でも活動データを取得し、登録済みのイベントが一覧に出ることを確かめる。 */
const activityEvent = (title: string): RouteCase['rendered'] => {
  return async (page) => {
    await titled(page, title)
    await expect(page.getByRole('main').getByRole('heading', { name: EVENT_TITLE })).toHaveCount(1)
  }
}

const AUTH_ROUTES: RouteCase[] = [
  {
    path: '/me',
    rendered: async (page) => {
      await titled(page, 'マイページ')
      await expect(link(page, 'さっぽろたんの詳細を見る')).toBeVisible()
    }
  },
  {
    path: '/me/favorites',
    rendered: async (page) => {
      await titled(page, '推しのビッカメ娘')
      await expect(link(page, 'さっぽろたんの詳細を見る')).toBeVisible()
    }
  },
  {
    path: '/me/visited',
    rendered: async (page) => {
      await titled(page, '訪れた店舗')
      await expect(page.getByRole('link', { name: 'さっぽろたんの詳細を見る' })).toHaveCount(1)
    }
  },
  { path: '/me/interested', rendered: activityEvent('気になるイベント') },
  { path: '/me/completed', rendered: activityEvent('達成したイベント') },
  {
    path: '/badges',
    rendered: async (page) => {
      await titled(page, 'バッジコレクション')
      await expect(page.getByRole('button', { name: `${STORE_BADGE_NAME} の詳細を見る`, exact: true })).toBeVisible()
    }
  }
]

const eventForm: RouteCase['rendered'] = async (page) => {
  await titled(page, 'イベント編集')
  await expect(page.getByLabel('イベント名', { exact: true })).toHaveValue(EVENT_TITLE)
}

const detail = (title: string, value: string): RouteCase['rendered'] => {
  return async (page) => {
    await titled(page, title)
    await expect(text(page, value)).toBeVisible()
  }
}

const ADMIN_ROUTES: RouteCase[] = [
  {
    path: '/admin',
    rendered: async (page) => {
      await titled(page, '管理画面')
      await expect(page.locator('main a[href="/admin/events"]')).toBeVisible()
    }
  },
  { path: '/admin/events', rendered: detail('イベント管理', EVENT_TITLE) },
  {
    path: '/admin/events/new',
    rendered: async (page) => {
      await titled(page, '新規イベント登録')
      await expect(page.getByRole('button', { name: '確認する' })).toBeVisible()
    }
  },
  { path: `/admin/events/${EVENT_ID}`, finalPath: `/admin/events/${EVENT_ID}/edit`, rendered: eventForm },
  { path: `/admin/events/${EVENT_ID}/edit`, rendered: eventForm },
  { path: '/admin/event-groups', rendered: detail('イベントグループ管理', ADMIN_GROUP_TITLE) },
  { path: '/admin/event-groups/new', rendered: (page) => titled(page, 'イベントグループの新規作成') },
  {
    path: `/admin/event-groups/${ADMIN_GROUP_ID}/edit`,
    rendered: detail('イベントグループの編集', 'このグループに所属（0 件）')
  },
  { path: '/admin/badges', rendered: detail('バッジ管理', ADMIN_BADGE_NAME) },
  { path: '/admin/badges/ranking', rendered: detail('バッジ所持数ランキング', ADMIN_RANKER_NAME) },
  {
    path: '/admin/bot',
    rendered: async (page) => {
      await titled(page, '投稿設定・接続状態')
      await expect(page.locator('dl > div').filter({ hasText: 'イベント判定の登録閾値' })).toContainText('90%')
      await expect(page.getByRole('button', { name: '編集', exact: true })).toBeVisible()
    }
  },
  { path: '/admin/comments', rendered: detail('コメント管理', COMMENT_BODY) },
  {
    path: '/admin/webhooks',
    rendered: async (page) => {
      await titled(page, 'Webhook 受信履歴')
      await expect(link(page, /の判定詳細$/)).toBeVisible()
    }
  },
  { path: `/admin/webhooks/${WEBHOOK_POST_ID}`, rendered: detail('Webhook 受信詳細', WEBHOOK_POST_TEXT) },
  { path: '/admin/users', rendered: detail('ユーザー管理', ADMIN_USER_NAME) },
  { path: '/admin/twitter', rendered: (page) => titled(page, TWITTER_NAME) },
  { path: '/admin/event-posts', rendered: detail('自動作成イベント', EVENT_TITLE) }
]

/**
 * 自動検出ビューワは開発サーバー専用。本番ビルドでは案内だけを出し、手元データの API を呼ばない。
 * 呼び出しは installAllAdminRoutesApi の unhandled に残る。
 */
const localServerOnly: RouteCase['rendered'] = async (page) => {
  await titled(page, 'イベント自動検出')
  await expect(page.getByText('この画面は開発サーバー（bun dev）でだけ使えます。')).toBeVisible()
}

const EVENT_DETECT_ROUTES: RouteCase[] = [
  { path: '/admin/event-detect', rendered: localServerOnly },
  // 一覧は既定の検索条件を URL に書き足す。
  {
    path: '/admin/event-detect/posts',
    finalPath: '/admin/event-detect/posts?scope=unlabeled&dedup=true&page=1',
    rendered: localServerOnly
  },
  {
    path: '/admin/event-detect/events',
    finalPath: '/admin/event-detect/events?mode=end_candidate',
    rendered: localServerOnly
  },
  { path: `/admin/event-detect/events/${EVENT_ID}`, rendered: localServerOnly },
  {
    path: '/admin/event-detect/emulated',
    finalPath: '/admin/event-detect/emulated?page=1',
    rendered: localServerOnly
  },
  { path: '/admin/event-detect/emulated/sapporo-1', rendered: localServerOnly },
  { path: '/admin/event-detect/gaps', rendered: localServerOnly },
  { path: '/admin/event-detect/keywords', rendered: localServerOnly },
  { path: '/admin/event-detect/charts', rendered: localServerOnly }
]

test.describe('公開ルート', () => {
  for (const route of PUBLIC_ROUTES) {
    test(`${route.path} を表示する`, async ({ page }) => {
      const guards = attachPageErrorGuards(page)
      const api = await installAppApiStub(page)
      await expectRoute(page, route)
      expect(api.unhandled).toEqual([])
      guards.assertClean()
    })
  }
})

test.describe('ログインが必要なルート', () => {
  for (const route of AUTH_ROUTES) {
    test(`${route.path} を表示する`, async ({ page }) => {
      const guards = attachPageErrorGuards(page)
      const store = await installUserApi(page)
      store.favorites.add('sapporo')
      store.stores.add('sapporo')
      store.interested.add(EVENT_ID)
      store.completed.add(EVENT_ID)
      await seedAuthenticatedFirebaseUser(page)
      await expectRoute(page, route)
      expect(store.session).toBe(true)
      guards.assertClean()
    })
  }
})

test.describe('管理ルート', () => {
  for (const route of [...ADMIN_ROUTES, ...EVENT_DETECT_ROUTES]) {
    test(`${route.path} を表示する`, async ({ page }) => {
      const guards = attachPageErrorGuards(page)
      const api = await installAllAdminRoutesApi(page)
      await expectRoute(page, route)
      // 開発時の素通しではなく、本番と同じ Access の判定を通っていること。
      expect(api.identityRequests).toBeGreaterThan(0)
      expect(api.unhandled).toEqual([])
      guards.assertClean()
    })
  }
})
