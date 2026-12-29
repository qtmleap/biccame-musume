import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import type { WebhookLinkedEvent } from '@biccame/shared/schemas/webhook.dto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as router from '@tanstack/react-router'
import dayjs from 'dayjs'
import { act, createElement, isValidElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { toast } from 'sonner'
import { BotManagement } from '@/components/admin/bot-management'
import { WebhookEventLinkConfirm } from '@/components/admin/webhook-event-link-confirm'
import { WebhookEventLinkSearch, WebhookEventSearchResults } from '@/components/admin/webhook-event-link-dialog'
import { LINK_ASK_ACTION, LINK_ASK_FAILED } from '@/components/admin/webhook-event-link-stage'
import { WebhookJobList } from '@/components/admin/webhook-job-list'
import * as errorToastHook from '@/hooks/use-error-toast'
import { client } from '@/utils/client'
import { baseJob, postId, renderDetail } from './fixtures/webhook-rejudge'

const LINK_ERROR_ID = 'webhook-event-link-error'

/**
 * DOM ライブラリを入れずに useEffect まで動かすための最小の描画先。
 * 描画する部品は必ず null を返すので、DOM ノードは作られない。
 */
const createHeadlessRoot = () => {
  const listeners = { addEventListener: () => {}, removeEventListener: () => {} }
  Reflect.set(globalThis, 'window', { HTMLIFrameElement: class {} })
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  const container: Element = Object.assign(Object.create(null), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: { nodeType: 9, ...listeners },
    ...listeners
  })
  const root = createRoot(container)
  return {
    render: async (node: ReactNode) => {
      await act(async () => root.render(node))
    },
    unmount: async () => {
      await act(async () => root.unmount())
      Reflect.deleteProperty(globalThis, 'window')
      Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
    }
  }
}

/** 要素の木から、条件に合う最初の要素の props を探す。 */
const findProps = (
  node: ReactNode,
  matches: (type: unknown, props: Record<string, unknown>) => boolean
): Record<string, unknown> | undefined => {
  if (Array.isArray(node)) {
    return node.map((child) => findProps(child, matches)).find((found) => found !== undefined)
  }
  if (!isValidElement<Record<string, unknown> & { children?: ReactNode }>(node)) return undefined
  return matches(node.type, node.props) ? node.props : findProps(node.props.children, matches)
}

const call = async (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== 'function') throw new Error('handler is not a function')
  await act(async () => {
    await handler(...args)
  })
}

const errorToast = spyOn(toast, 'error')
beforeEach(() => {
  errorToast.mockClear()
  errorToast.mockImplementation(() => 'toast-id')
})
afterEach(() => errorToast.mockReset())

describe('useErrorToast', () => {
  const Probe = ({ message, id }: { message: string | null | undefined; id?: string }) => {
    errorToastHook.useErrorToast(message, { id, duration: 8000 })
    return null
  }

  test('同じ文言の再描画では出し直さず、文言か id が変わるか、一度消えて再び現れたら出す', async () => {
    const root = createHeadlessRoot()
    const show = (message: string | null | undefined, id = 'a') => root.render(createElement(Probe, { message, id }))
    try {
      await show(undefined)
      await show('')
      expect(errorToast).not.toHaveBeenCalled()

      await show('失敗A')
      await show('失敗A')
      expect(errorToast).toHaveBeenCalledTimes(1)
      expect(errorToast).toHaveBeenLastCalledWith('失敗A', { id: 'a', description: undefined, duration: 8000 })

      await show('失敗B')
      expect(errorToast).toHaveBeenCalledTimes(2)
      await show('失敗B', 'b')
      expect(errorToast).toHaveBeenCalledTimes(3)

      await show(null, 'b')
      expect(errorToast).toHaveBeenCalledTimes(3)
      await show('失敗B', 'b')
      expect(errorToast).toHaveBeenCalledTimes(4)
    } finally {
      await root.unmount()
    }
  })
})

/** 静的描画では effect が動かないため、画面がフックへ渡した値（エラーがあるものだけ）を確かめる。 */
const reportedErrors = async (render: () => Promise<string>) => {
  const spy = spyOn(errorToastHook, 'useErrorToast')
  try {
    const markup = await render()
    return { markup, errors: spy.mock.calls.filter(([message]) => Boolean(message)) }
  } finally {
    spy.mockRestore()
  }
}

describe('受信詳細のエラーは DOM に出さずトーストへ渡す', () => {
  test('処理エラー・通知エラー・通知結果不明を、長めの表示時間と別々の id で知らせる', async () => {
    const { markup, errors } = await reportedErrors(() =>
      renderDetail({
        ...baseJob,
        status: 'failed',
        lastError: 'extraction_timeout',
        notificationStatus: 'unknown',
        notificationError: 'network'
      })
    )
    const key = `${postId}:post`
    expect(errors).toEqual([
      [
        expect.stringContaining('処理エラー: extraction_timeout'),
        { id: `webhook-job-last-error:${key}`, duration: 8000 }
      ],
      ['通知エラー: network', { id: `webhook-job-notification-error:${key}`, duration: 8000 }],
      [expect.stringContaining('重複'), { id: `webhook-job-notification-unknown:${key}`, duration: 10000 }]
    ])
    expect(markup).not.toContain('処理エラー')
    expect(markup).not.toContain('通知エラー')
    expect(markup).not.toMatch(/<p\b[^>]*text-destructive/)
  })

  test('エラーが無ければ何も知らせない', async () => {
    const { errors } = await reportedErrors(() => renderDetail(baseJob))
    expect(errors).toEqual([])
  })
})

describe('一覧と Bot 設定の取得エラー', () => {
  test('受信履歴・Bot 設定の画面に、赤字のエラー文を直接描かない', async () => {
    for (const path of [
      'workers/web/src/app/components/admin/webhook-job-list.tsx',
      'workers/web/src/app/components/admin/bot-management.tsx',
      'workers/web/src/app/components/admin/webhook-prompt-dialog.tsx',
      'workers/web/src/app/components/admin/webhook-event-link-dialog.tsx',
      'workers/web/src/app/components/admin/webhook-event-link-confirm.tsx'
    ]) {
      const source = await Bun.file(path).text()
      expect(source, path).not.toContain("text-destructive'>")
      expect(source, path).not.toContain("role='alert'")
    }
  })

  test('設定の取得結果に含まれるエラーをトーストへ渡す', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['admin', 'bot', 'status'], {
      fetchedAt: '2026-10-05T03:00:00.000Z',
      botConnected: false,
      discord: null,
      error: '合成した設定エラー',
      webhook: {
        configured: true,
        queueConfigured: true,
        model: 'clef',
        extractionModel: 'claude-sonnet-5-6',
        eventThreshold: 0.9,
        ignoreThreshold: 0.5,
        choiceThreshold: 0.9,
        fieldThresholds: {}
      }
    })
    const routeTree = router.createRootRoute({ component: BotManagement })
    const history = router.createMemoryHistory({ initialEntries: ['/'] })
    const appRouter = router.createRouter({ routeTree, history })
    try {
      await appRouter.load()
      const { markup, errors } = await reportedErrors(async () =>
        renderToStaticMarkup(
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(router.RouterProvider, { router: appRouter })
          )
        )
      )
      expect(errors).toEqual([['合成した設定エラー', { id: 'admin-bot-status-detail-error' }]])
      expect(markup).not.toContain('合成した設定エラー')
    } finally {
      queryClient.clear()
    }
  })

  test('受信履歴の取得に失敗したら 1 回だけトーストで知らせる', async () => {
    const queryClient = new QueryClient()
    // 一覧のほかに画面が読むもの（キャラクターと Bot の状態）は、通信させない。
    queryClient.setQueryData(['characters'], [])
    const botStatus = spyOn(client, 'getAdminBotStatus').mockImplementation(() => new Promise(() => {}))
    const list = spyOn(client, 'listAdminWebhookJobs').mockImplementation(async () => {
      throw new Error('Synthetic list failure')
    })
    // ルーターは DOM ノードを作るため使わず、遷移の関数だけ差し替える。
    const navigate = spyOn(router, 'useNavigate').mockImplementation(() => async () => {})
    const Probe = () => {
      // 画面の部品を関数として呼び、フックだけを動かす（描画結果は捨てる）。
      WebhookJobList()
      return null
    }
    const root = createHeadlessRoot()
    try {
      await root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Probe)))
      await act(async () => {
        await Bun.sleep(20)
      })
      expect(errorToast.mock.calls.filter(([message]) => String(message).startsWith('受信履歴'))).toEqual([
        [
          '受信履歴を取得できませんでした。更新から再試行できます。',
          { id: 'webhook-job-list-error', description: undefined, duration: undefined }
        ]
      ])
    } finally {
      await root.unmount()
      navigate.mockRestore()
      list.mockRestore()
      botStatus.mockRestore()
      queryClient.clear()
    }
  })
})

describe('連携ダイアログの失敗はトーストで知らせる', () => {
  const suggestion: WebhookLinkedEvent = {
    eventId: '550e8400-e29b-41d4-a716-446655440077',
    title: '合成イベント',
    probability: 0.8
  }
  const failingLink = () =>
    mock(async (_eventId: string) => {
      throw new Error('Synthetic link failure')
    })

  test('確認の段階で連携に失敗したら、閉じずに共通の id のトーストを出す', async () => {
    const onLink = failingLink()
    const onClose = mock(() => {})
    const captured: { tree: ReactNode } = { tree: null }
    const Probe = () => {
      captured.tree = WebhookEventLinkConfirm({
        suggestion,
        replacing: false,
        ended: false,
        canLink: true,
        isPending: false,
        onLink,
        onClose,
        onChooseOther: () => {}
      })
      return null
    }
    const root = createHeadlessRoot()
    try {
      await root.render(createElement(Probe))
      const button = findProps(captured.tree, (_type, props) => props.children === LINK_ASK_ACTION)
      await call(button?.onClick)
      expect(onLink).toHaveBeenCalledTimes(1)
      expect(onClose).not.toHaveBeenCalled()
      expect(errorToast.mock.calls).toEqual([[LINK_ASK_FAILED, { id: LINK_ERROR_ID }]])
    } finally {
      await root.unmount()
    }
  })

  test('検索の段階: 一覧の取得失敗と、連携の失敗をそれぞれトーストで知らせる', async () => {
    const onLink = failingLink()
    const captured: { tree: ReactNode } = { tree: null }
    const Probe = () => {
      captured.tree = WebhookEventLinkSearch({
        disabled: false,
        isPending: false,
        replacing: false,
        ended: false,
        scope: { stores: [], postedAt: '2026-10-10T03:00:00.000Z' },
        onLink,
        onClose: () => {}
      })
      return null
    }
    const events = spyOn(client, 'getAdminEvents').mockImplementation(async () => {
      throw new Error('Synthetic events failure')
    })
    const queryClient = new QueryClient()
    const root = createHeadlessRoot()
    const render = () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Probe)))
    try {
      await render()
      await act(async () => {
        await Bun.sleep(20)
      })
      expect(errorToast.mock.calls).toEqual([
        [
          'イベントを取得できませんでした。',
          { id: 'webhook-event-link-events-error', description: undefined, duration: undefined }
        ]
      ])

      // 取得できた状態にして、一覧から選んで送信する。
      events.mockImplementation(async () => [])
      await act(async () => {
        queryClient.setQueryData(
          ['admin-events'],
          [
            {
              uuid: suggestion.eventId,
              title: suggestion.title,
              category: 'limited_card',
              stores: ['akiba'],
              characterIds: [],
              startDate: dayjs('2026-10-09T00:00:00Z').toDate(),
              conditions: []
            }
          ]
        )
        await Bun.sleep(20)
      })
      errorToast.mockClear()
      const results = findProps(captured.tree, (type) => type === WebhookEventSearchResults)
      await call(results?.onSelect, suggestion.eventId)
      const form = findProps(captured.tree, (type) => type === 'form')
      await call(form?.onSubmit, { preventDefault: () => {} })
      expect(onLink).toHaveBeenCalledWith(suggestion.eventId)
      expect(errorToast.mock.calls).toEqual([
        ['連携に失敗しました。内容を確認して再試行してください。', { id: LINK_ERROR_ID }]
      ])
    } finally {
      await root.unmount()
      events.mockRestore()
      queryClient.clear()
    }
  })
})
