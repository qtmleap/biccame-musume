import { describe, expect, spyOn, test } from 'bun:test'
import { type FieldThresholds, resolveFieldThresholds } from '@biccame/shared/event-detect/detection'
import type { AdminBotModel, AdminBotStatus } from '@biccame/shared/schemas/admin-bot.dto'
import { DEFAULT_EXTRACTION_MODEL, EXTRACTION_MODEL_PRESETS } from '@biccame/shared/schemas/webhook.dto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { toast } from 'sonner'
import { ExtractionModelRow, extractionModelOptions } from '@/components/admin/bot-extraction-model-row'
import { BotManagement } from '@/components/admin/bot-management'
import { EXTRACTION_MODEL_EMPTY_ERROR } from '@/components/admin/field-threshold-form'
import {
  ADMIN_BOT_QUERY_KEY,
  useAdminBotConfiguration,
  useAdminBotConnection,
  useAdminBotTest
} from '@/hooks/use-admin-bot'

import { client } from '@/utils/client'
import { discordStatus, fetchedAt, renderSettings, savedThresholds, settingMarkup } from './fixtures/bot-configuration'

const expectNeutral = (markup: string, label: string, text: string) => {
  const setting = settingMarkup(markup, label)
  expect(setting).toContain(text)
  expect(setting).not.toContain('text-status-ongoing-foreground')
  expect(setting).not.toContain('lucide-circle-check')
}

describe('Bot設定の成功表示', () => {
  test('形式確認済み設定と配置済みQueueは緑色のチェックを表示する', async () => {
    const markup = await renderSettings(discordStatus('valid'), true)
    for (const label of ['web Worker', 'Discord Token', '通知先チャンネル設定', '処理Queue']) {
      const setting = settingMarkup(markup, label)
      expect(setting).toContain('設定済み')
      expect(setting).not.toContain('形式確認済み')
      expect(setting).toContain('text-status-ongoing-foreground')
      expect(setting).toContain('lucide-circle-check')
      expect(setting).toContain('aria-hidden="true"')
    }
    expect(markup.match(/text-status-ongoing-foreground/g)).toHaveLength(5)
    expectNeutral(markup, 'Discord 接続状態', '未確認')
    expectNeutral(markup, '送信権限', '未確認')
    expectNeutral(markup, 'X 投稿', '無効')
    expectNeutral(markup, 'Discord 公開投稿', '無効')
    expect(markup).toContain('常時有効')
  })

  test.each(['missing', 'invalid'] as const)('設定%sは成功表示しない', async (setting) => {
    const markup = await renderSettings(discordStatus(setting), false)
    const text = setting === 'missing' ? '未設定' : '形式不正'
    expectNeutral(markup, 'Discord Token', text)
    expectNeutral(markup, '通知先チャンネル設定', text)
    expectNeutral(markup, '処理Queue', '未設定')
  })

  test('X投稿とDiscord公開投稿の有効フラグは設定確認の成功色と区別する', async () => {
    const markup = await renderSettings(
      { ...discordStatus('valid'), xPostingEnabled: true, discordPostingEnabled: true },
      true
    )
    for (const label of ['X 投稿', 'Discord 公開投稿']) {
      const setting = settingMarkup(markup, label)
      expect(setting).toContain('有効')
      expect(setting).not.toContain('text-status-ongoing-foreground')
    }
  })

  test('取得不能な設定を未設定や成功へ変換しない', async () => {
    const markup = await renderSettings(null, false)
    expectNeutral(markup, 'Discord Token', '設定を取得できない')
    expectNeutral(markup, '通知先チャンネル設定', '設定を取得できない')
    expectNeutral(markup, 'Discord 接続状態', '設定を取得できない')
    expectNeutral(markup, 'X 投稿', '未確認')
    expectNeutral(markup, 'Discord 公開投稿', '未確認')
  })

  test('接続や送信権限の失敗は成功色を使わない', async () => {
    const markup = await renderSettings(
      { ...discordStatus('valid'), connection: 'authorization', sendPermission: 'denied' },
      true
    )
    expectNeutral(markup, 'Discord 接続状態', 'チャンネルへのアクセス不可')
    expectNeutral(markup, '送信権限', '送信権限なし')
  })

  test('接続成功は設定形式の成功とは区別した文言で表示する', async () => {
    const markup = await renderSettings(
      { ...discordStatus('valid'), connection: 'connected', sendPermission: 'allowed' },
      true
    )
    const connection = settingMarkup(markup, 'Discord 接続状態')
    expect(connection).toContain('認証・チャンネルアクセス成功')
    expect(connection).toContain('text-status-ongoing-foreground')
    expect(connection).toContain('lucide-circle-check')
    expect(connection).not.toContain('形式確認済み')
  })
})

const buttonsOf = (markup: string) =>
  [...markup.matchAll(/<button\b[^>]*>.*?<\/button>/g)].map(([html]) => ({
    html,
    label: html.replace(/<[^>]*>/g, '').trim()
  }))

test('読み取り専用の画面には塗りの主ボタンが無く、送信テストと接続確認は枠線ボタンになる', async () => {
  const buttons = buttonsOf(await renderSettings(discordStatus('valid'), true))
  expect(buttons.map(({ label }) => label)).toEqual(['接続確認', '送信テスト', '編集'])
  for (const { html, label } of buttons) {
    expect(html, label).toContain('data-variant="outline"')
    expect(html, label).toContain('border-card-border')
    expect(html, label).not.toMatch(/(?<![\w:-])bg-(brand|primary)(?![\w/-])/)
  }
})

test('設定は読み取り専用で開き、判定モデルを文字で表示して保存・キャンセルを出さない', async () => {
  const markup = await renderSettings(discordStatus('valid'), true)
  expect(settingMarkup(markup, '判定モデル')).toBe('clef')
  expect(markup).not.toContain('<input')
  expect(markup).not.toContain('role="combobox"')
  expect(markup).not.toContain('<footer')
  expect(markup).not.toContain('保存')
  expect(markup).not.toContain('キャンセル')
})

test('説明の文章を画面に出さない', async () => {
  const markup = await renderSettings(discordStatus('valid'), true)
  for (const prose of [
    'シークレットの値は表示しません',
    'DISCORD_TOKEN',
    '別機能です',
    '正解率を保証しません',
    '使うモデルIDです'
  ])
    expect(markup, prose).not.toContain(prose)
})

test('抽出・タイトルモデルは読み取り専用で開き、プリセットもプリセット以外も保存済みのIDを文字で表示する', async () => {
  for (const model of [DEFAULT_EXTRACTION_MODEL, 'claude-sonnet-5-7']) {
    const markup = await renderSettings(discordStatus('valid'), true, model)
    expect(settingMarkup(markup, '抽出・タイトルモデル')).toBe(model)
    expect(markup.indexOf('抽出・タイトルモデル')).toBeGreaterThan(markup.indexOf('判定モデル'))
    expect(markup.indexOf('抽出・タイトルモデル')).toBeLessThan(markup.indexOf('イベント判定の登録閾値'))
  }
})

/** 「編集」を押した後の抽出・タイトルモデルの行。 */
const renderEditingExtractionModel = (
  value: string,
  error?: string,
  gateway: { models?: readonly AdminBotModel[]; modelsLoading?: boolean; onRefreshModels?: () => void } = {}
) =>
  settingMarkup(
    renderToStaticMarkup(
      createElement(ExtractionModelRow, {
        value,
        customMode: false,
        error,
        editing: true,
        disabled: false,
        onChange: () => {},
        ...gateway
      })
    ),
    '抽出・タイトルモデル'
  )

test('編集中の抽出・タイトルモデルは、プリセットの保存値なら選択欄だけを出し、説明文や手入力欄は出さない', () => {
  const row = renderEditingExtractionModel(DEFAULT_EXTRACTION_MODEL)
  expect(row).toContain('role="combobox"')
  expect(row).toContain('aria-label="抽出・タイトルモデル"')
  expect(row).not.toContain('disabled=""')
  expect(row).not.toContain('<input')
  expect(row).not.toContain('<p ')
})

test('編集中の抽出・タイトルモデルは、プリセット以外の保存値なら手入力欄にそのIDを出す', () => {
  const row = renderEditingExtractionModel('claude-sonnet-5-7')
  const input = row?.match(/<input\b[^>]*>/)?.[0]
  expect(input).toContain('aria-label="カスタム抽出・タイトルモデルID"')
  expect(input).toContain('value="claude-sonnet-5-7"')
  expect(input).toContain('aria-invalid="false"')
  expect(input).not.toContain('aria-describedby')
})

test('抽出・タイトルモデルの不正な入力は、エラーを出して入力欄と関連付ける', () => {
  const row = renderEditingExtractionModel('', EXTRACTION_MODEL_EMPTY_ERROR)
  const input = row?.match(/<input\b[^>]*>/)?.[0]
  expect(input).toContain('aria-invalid="true"')
  expect(input).toContain('aria-describedby="extraction-model-error"')
  expect(row).toContain('id="extraction-model-error" role="alert"')
  expect(row).toContain(EXTRACTION_MODEL_EMPTY_ERROR)
})

const gatewayModels: readonly AdminBotModel[] = [
  { id: 'gpt-5.4' },
  { id: 'claude-opus-5-6-20261201', displayName: 'Claude Opus 5.6' }
]

test('ゲートウェイの一覧があれば候補にし、表示名があればIDと併記する', () => {
  expect(extractionModelOptions(gatewayModels)).toEqual([
    { id: 'gpt-5.4', label: 'gpt-5.4' },
    { id: 'claude-opus-5-6-20261201', label: 'Claude Opus 5.6 (claude-opus-5-6-20261201)' }
  ])
})

test('ゲートウェイの一覧が未取得か空なら既定の候補を出す', () => {
  for (const models of [undefined, []]) {
    expect(extractionModelOptions(models)).toEqual(EXTRACTION_MODEL_PRESETS.map((id) => ({ id, label: id })))
    expect(renderEditingExtractionModel(DEFAULT_EXTRACTION_MODEL, undefined, { models })).not.toContain('<input')
    expect(renderEditingExtractionModel('gpt-5.4', undefined, { models })).toContain('value="gpt-5.4"')
  }
})

test.each(gatewayModels.map(({ id }) => id))('ゲートウェイの一覧にあるモデル%sは手入力にしない', (id) => {
  const row = renderEditingExtractionModel(id, undefined, { models: gatewayModels })
  expect(row).toContain('role="combobox"')
  expect(row).not.toContain('<input')
})

test('ゲートウェイの一覧に無い保存値は手入力欄に出す', () => {
  const row = renderEditingExtractionModel('claude-sonnet-5-7', undefined, { models: gatewayModels })
  expect(row).toContain('value="claude-sonnet-5-7"')
})

test('モデル一覧の再取得ボタンは、指定したときだけ出し、取得中は回転して押せない', () => {
  expect(renderEditingExtractionModel(DEFAULT_EXTRACTION_MODEL)).not.toContain('モデル一覧を再取得')
  const refreshButton = (modelsLoading: boolean) => {
    const row = renderEditingExtractionModel(DEFAULT_EXTRACTION_MODEL, undefined, {
      modelsLoading,
      onRefreshModels: () => {}
    })
    return row?.match(/<button\b[^>]*aria-label="モデル一覧を再取得"[^>]*>.*?<\/button>/)?.[0]
  }
  expect(refreshButton(false)).toBeDefined()
  expect(refreshButton(false)).not.toContain('animate-spin')
  expect(refreshButton(false)).not.toContain('disabled=""')
  expect(refreshButton(true)).toContain('animate-spin')
  expect(refreshButton(true)).toContain('disabled=""')
})

test('設定を取得するまでは編集も保存もできない', async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const routeTree = createRootRoute({ component: BotManagement })
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/'] }) })
  try {
    await router.load()
    const markup = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: queryClient }, createElement(RouterProvider, { router }))
    )
    expect(markup).toContain('設定を取得しています。')
    expect(buttonsOf(markup).map(({ label }) => label)).toEqual(['接続確認', '送信テスト'])
  } finally {
    queryClient.clear()
  }
})

test('model save uses the typed payload and updates cached model without stale readback', async () => {
  const editedThresholds: FieldThresholds = { ...savedThresholds, status: 0.7, start_date: 0.99 }
  // 判定全体の3つ。初期値（0.9 / 0.5 / 0.9）と全て違う値にして、反映漏れを検出する。
  const editedEvent = { eventThreshold: 0.95, ignoreThreshold: 0.3, choiceThreshold: 0.85 }
  const queryClient = new QueryClient()
  const initial: AdminBotStatus = {
    fetchedAt,
    botConnected: false,
    discord: null,
    error: null,
    webhook: {
      configured: true,
      queueConfigured: true,
      model: 'clef',
      extractionModel: DEFAULT_EXTRACTION_MODEL,
      eventThreshold: 0.9,
      ignoreThreshold: 0.5,
      choiceThreshold: 0.9,
      fieldThresholds: savedThresholds
    }
  }
  queryClient.setQueryData(ADMIN_BOT_QUERY_KEY, initial)
  const captured: {
    mutation: ReturnType<typeof useAdminBotConfiguration> | null
    connection: ReturnType<typeof useAdminBotConnection> | null
    notification: ReturnType<typeof useAdminBotTest> | null
  } = { mutation: null, connection: null, notification: null }
  const Probe = () => {
    captured.mutation = useAdminBotConfiguration()
    captured.connection = useAdminBotConnection()
    captured.notification = useAdminBotTest()
    return null
  }
  // 保存 API と同じく、応答は常に全項目（足りない項目は既定値）にする。
  const save = spyOn(client, 'saveAdminBotConfiguration').mockImplementation(async (body) => ({
    ...body,
    extractionModel: body.extractionModel === undefined ? DEFAULT_EXTRACTION_MODEL : body.extractionModel,
    fieldThresholds: resolveFieldThresholds(body.thresholds.choiceThreshold, body.fieldThresholds)
  }))
  const read = spyOn(client, 'getAdminBotStatus').mockImplementation(async () => initial)
  const connection = spyOn(client, 'checkAdminBotConnection').mockImplementation(async () => ({
    ...initial,
    botConnected: true,
    discord: { ...discordStatus('valid'), connection: 'connected' }
  }))
  const notification = spyOn(client, 'testAdminBotNotification').mockImplementation(async () => ({
    status: 'sent',
    messageId: 'synthetic-message-id'
  }))
  const invalidate = spyOn(queryClient, 'invalidateQueries')
  const successToast = spyOn(toast, 'success')
  const errorToast = spyOn(toast, 'error')
  try {
    renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Probe)))
    if (captured.mutation === null) throw new Error('Configuration mutation unavailable')
    await captured.mutation.mutateAsync({
      model: 'clef-flash',
      extractionModel: 'claude-sonnet-5-7',
      thresholds: editedEvent,
      fieldThresholds: editedThresholds
    })
    expect(save).toHaveBeenCalledWith({
      model: 'clef-flash',
      extractionModel: 'claude-sonnet-5-7',
      thresholds: editedEvent,
      fieldThresholds: editedThresholds
    })
    expect(successToast).toHaveBeenCalledTimes(1)
    expect(successToast).toHaveBeenCalledWith('保存しました')
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.model).toBe('clef-flash')
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.extractionModel).toBe(
      'claude-sonnet-5-7'
    )
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.fieldThresholds).toEqual(
      editedThresholds
    )
    // 判定全体の3つも、保存した値でキャッシュを更新する（詳細画面の回答表が即座に新しい値で出る）。
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook).toMatchObject(editedEvent)
    expect(queryClient.getQueryState(ADMIN_BOT_QUERY_KEY)?.isInvalidated).toBe(false)
    expect(read).not.toHaveBeenCalled()
    if (captured.connection === null || captured.notification === null) throw new Error('Bot mutations unavailable')
    await captured.connection.mutateAsync()
    expect(connection).toHaveBeenCalledTimes(1)
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.discord?.connection).toBe('connected')
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.model).toBe('clef-flash')
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.extractionModel).toBe(
      'claude-sonnet-5-7'
    )
    // 接続確認の応答は保存前の古いしきい値を返す（KV の読み戻し）ため、画面にある保存値（3つと項目別）を引き継ぐ。
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.fieldThresholds).toEqual(
      editedThresholds
    )
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook).toMatchObject(editedEvent)
    await captured.notification.mutateAsync()
    expect(notification).toHaveBeenCalledTimes(1)
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.model).toBe('clef-flash')
    expect(invalidate).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    save.mockImplementation(async () => {
      throw new Error('Synthetic save failure')
    })
    await expect(
      captured.mutation.mutateAsync({
        model: 'clef',
        thresholds: { eventThreshold: 0.9, ignoreThreshold: 0.5, choiceThreshold: 0.9 },
        fieldThresholds: savedThresholds
      })
    ).rejects.toThrow('Synthetic save failure')
    expect(save).toHaveBeenCalledTimes(2)
    expect(successToast).toHaveBeenCalledTimes(1)
    expect(errorToast).toHaveBeenCalledTimes(1)
    expect(errorToast).toHaveBeenCalledWith('保存できませんでした')
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.model).toBe('clef-flash')
    // 保存に失敗しても、表示中の値（直前に保存できた値）は元に戻さない。
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook.fieldThresholds).toEqual(
      editedThresholds
    )
    expect(queryClient.getQueryData<AdminBotStatus>(ADMIN_BOT_QUERY_KEY)?.webhook).toMatchObject(editedEvent)
  } finally {
    save.mockRestore()
    read.mockRestore()
    connection.mockRestore()
    notification.mockRestore()
    invalidate.mockRestore()
    successToast.mockRestore()
    errorToast.mockRestore()
    queryClient.clear()
  }
})
