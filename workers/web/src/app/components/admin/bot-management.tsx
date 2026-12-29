import type { DiscordDeliveryResult, DiscordStatus } from '@biccame/shared/bot'
import type { ClefModel } from '@biccame/shared/event-detect/clef'
import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { CheckCircle2, Inbox, Pencil, RefreshCw, Send, XCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { BotActionConfirmation } from '@/components/admin/bot-action-confirmation'
import { ExtractionModelRow, JudgeModelRow } from '@/components/admin/bot-extraction-model-row'
import { BotSettingRow, BotSettingsLayout } from '@/components/admin/bot-settings-layout'
import { EventThresholdRows, FieldThresholdRows } from '@/components/admin/bot-threshold-rows'
import {
  botConfigurationForm,
  type FieldThresholdDrafts,
  type ThresholdKey
} from '@/components/admin/field-threshold-form'
import { Button } from '@/components/ui/button'
import {
  useAdminBotConfiguration,
  useAdminBotConnection,
  useAdminBotModels,
  useAdminBotStatus,
  useAdminBotTest
} from '@/hooks/use-admin-bot'
import { useErrorToast } from '@/hooks/use-error-toast'
import { cn } from '@/lib/utils'

const CONNECTION_LABELS: Record<DiscordStatus['connection'], string> = {
  unchecked: '未確認（接続確認を押してください）',
  unconfigured: '未設定または形式不正',
  connected: '認証・チャンネルアクセス成功',
  authentication: 'Discord認証失敗',
  authorization: 'チャンネルへのアクセス不可',
  rate_limit: 'Discordのレート制限',
  network: '通信失敗',
  upstream: 'Discord側の障害',
  unexpected_response: '応答を確認できません'
}

const CONFIGURATION_LABELS: Record<DiscordStatus['settings']['token'], string> = {
  valid: '設定済み',
  missing: '未設定',
  invalid: '形式不正'
}

const PERMISSION_LABELS: Record<DiscordStatus['sendPermission'], string> = {
  unknown: '未確認（チャンネルを読めても、送信できるとは限りません）',
  allowed: '権限あり（実際の送信はテストで確認してください）',
  denied: '送信権限なし'
}

const SettingStatus = ({ success, label }: { success: boolean; label: string }) => (
  <span className={cn('inline-flex items-center gap-2', success && 'text-status-ongoing-foreground')}>
    {success && <CheckCircle2 className='size-4' aria-hidden='true' />}
    {label}
  </span>
)

const SettingFlag = ({ enabled, configured = false }: { enabled: boolean; configured?: boolean }) => {
  if (configured) {
    return <SettingStatus success={enabled} label={enabled ? '設定済み' : '未設定'} />
  }
  return (
    <span className={cn('inline-flex items-center gap-2', enabled ? 'text-foreground' : 'text-muted-foreground')}>
      {enabled ? (
        <CheckCircle2 className='size-4' aria-hidden='true' />
      ) : (
        <XCircle className='size-4' aria-hidden='true' />
      )}
      {enabled ? '有効' : '無効'}
    </span>
  )
}

/** テスト送信の結果を知らせる。通信そのものの失敗は useAdminBotTest が知らせる。 */
const notifyTestResult = (result: DiscordDeliveryResult) => {
  if (result.status === 'sent') {
    toast.success('テスト送信に成功しました', { description: `メッセージID: ${result.messageId}` })
    return
  }
  if (result.status === 'unknown') {
    // 二重送信を避けるための注意なので、読み終えられるよう長めに出す。
    toast.error('送信結果を確認できませんでした', {
      description: 'Discordに届いている可能性があるため、自動では再送しません。',
      duration: 10000
    })
    return
  }
  toast.error('テスト送信に失敗しました', { description: result.kind })
}

const ADMIN_BOT_STATUS_DETAIL_ERROR_TOAST_ID = 'admin-bot-status-detail-error'

/** 接続確認の結果を知らせる。確認の要求そのものの失敗は useAdminBotConnection が知らせる。 */
const notifyConnectionResult = (discord: DiscordStatus | null) => {
  if (discord === null) {
    toast.error('接続を確認できませんでした', {
      id: ADMIN_BOT_STATUS_DETAIL_ERROR_TOAST_ID,
      description: '設定を取得できない'
    })
    return
  }
  if (discord.connection === 'connected') {
    toast.success('接続を確認しました')
    return
  }
  toast.error('接続を確認できませんでした', { description: CONNECTION_LABELS[discord.connection] })
}

export const BotManagement = () => {
  const status = useAdminBotStatus()
  const test = useAdminBotTest()
  const connection = useAdminBotConnection()
  const configuration = useAdminBotConfiguration()
  const loadError = status.isError ? '設定を取得できませんでした。接続確認から再試行できます。' : undefined
  useErrorToast(loadError, { id: 'admin-bot-status-error' })
  useErrorToast(status.data?.error, { id: ADMIN_BOT_STATUS_DETAIL_ERROR_TOAST_ID })
  // 設定は読み取り専用で表示し、「編集」を押した間だけ入力欄を出す。
  const [editing, setEditing] = useState(false)
  // モデル一覧は編集に入ってから取得する。
  const modelsQuery = useAdminBotModels(editing)
  const modelsErrorMessage =
    modelsQuery.data === undefined
      ? 'ゲートウェイからモデル一覧を取得できませんでした。既定候補または手入力で設定できます。'
      : 'モデル一覧の再取得に失敗しました。直前に取得した一覧を表示しています。'
  useErrorToast(editing && modelsQuery.isError ? modelsErrorMessage : undefined, { id: 'admin-bot-models-error' })
  const editButton = useRef<HTMLButtonElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const [selectedModel, setSelectedModel] = useState<ClefModel | null>(null)
  // customMode は、プルダウンで「カスタム（手入力）」を選んでいるか。
  const [extractionDraft, setExtractionDraft] = useState<{ value: string; customMode: boolean } | null>(null)
  // 編集中のしきい値（%の入力文字列）。判定全体の3つと項目別の12項目。編集していない項目は保存済みの値を出す。
  const [drafts, setDrafts] = useState<FieldThresholdDrafts>({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const savedThresholds = status.data?.webhook.fieldThresholds
  const webhook = status.data?.webhook
  const savedEventThresholds =
    webhook === undefined
      ? undefined
      : {
          eventThreshold: webhook.eventThreshold,
          ignoreThreshold: webhook.ignoreThreshold,
          choiceThreshold: webhook.choiceThreshold
        }
  const form = botConfigurationForm({
    savedModel: status.data?.webhook.model,
    selectedModel,
    savedExtractionModel: status.data?.webhook.extractionModel,
    extractionModelDraft: extractionDraft === null ? null : extractionDraft.value,
    savedEventThresholds,
    savedThresholds,
    drafts,
    busy: configuration.isPending || status.isFetching || connection.isPending || test.isPending
  })
  const discord = status.data?.discord
  const canTest =
    status.data?.botConnected === true &&
    discord !== null &&
    discord !== undefined &&
    discord.configured.token &&
    discord.configured.channel &&
    discord.sendPermission !== 'denied'

  const sendTest = async () => {
    try {
      const result = await test.mutateAsync()
      setConfirmOpen(false)
      notifyTestResult(result)
    } catch {
      // 送信失敗はmutationの通知に任せ、確認画面を維持する。
    }
  }

  // 押したボタンが画面から消えるため、切り替えを反映してから次の操作先へフォーカスを移す。
  const openEditor = () => {
    flushSync(() => setEditing(true))
    modelTrigger.current?.focus()
  }

  /** 編集中の入力（判定モデル・抽出モデルと全てのしきい値）を捨てて、保存済みの値の表示に戻す。 */
  const closeEditor = () => {
    flushSync(() => {
      setSelectedModel(null)
      setExtractionDraft(null)
      setDrafts({})
      setEditing(false)
    })
    editButton.current?.focus()
  }

  const save = () => {
    // 失敗したら編集中の入力を残し、通知は mutation に任せる。成功したら status キャッシュが保存値に更新されている。
    if (form.request !== null) configuration.mutate(form.request, { onSuccess: closeEditor })
  }

  const changeThreshold = (key: ThresholdKey, value: string) => setDrafts((current) => ({ ...current, [key]: value }))
  const thresholdRows = {
    drafts,
    errors: form.errors,
    editing,
    disabled: configuration.isPending,
    onChange: changeThreshold
  }

  return (
    <BotSettingsLayout
      title='投稿設定・接続状態'
      actions={
        <>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={() =>
              connection.mutate(undefined, { onSuccess: (result) => notifyConnectionResult(result.discord) })
            }
            disabled={status.isFetching || connection.isPending || test.isPending}
          >
            <RefreshCw className={cn('size-4', connection.isPending && 'animate-spin')} />
            接続確認
          </Button>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={() => setConfirmOpen(true)}
            disabled={!canTest || connection.isPending || test.isPending}
          >
            <Send className='size-4' />
            送信テスト
          </Button>
        </>
      }
    >
      <div aria-live='polite' className='mb-5 text-sm'>
        {status.isPending && <p className='text-muted-foreground'>設定を取得しています。</p>}
        {status.data && (
          <p className='text-muted-foreground'>
            設定取得: {dayjs(status.data.fetchedAt).format('YYYY/MM/DD HH:mm:ss')}
          </p>
        )}
      </div>
      {status.data && (
        <div className='space-y-8'>
          <section>
            <h2 className='mb-2 text-lg font-semibold md:text-xl'>投稿設定</h2>
            <dl>
              <BotSettingRow label='web Worker'>
                <SettingFlag enabled={status.data.botConnected} configured />
              </BotSettingRow>
              <BotSettingRow label='Discord Token'>
                {discord ? (
                  <SettingStatus
                    success={discord.settings.token === 'valid'}
                    label={CONFIGURATION_LABELS[discord.settings.token]}
                  />
                ) : (
                  '設定を取得できない'
                )}
              </BotSettingRow>
              <BotSettingRow label='通知先チャンネル設定'>
                {discord ? (
                  <SettingStatus
                    success={discord.settings.channel === 'valid'}
                    label={CONFIGURATION_LABELS[discord.settings.channel]}
                  />
                ) : (
                  '設定を取得できない'
                )}
              </BotSettingRow>
              <BotSettingRow label='Discord 接続状態'>
                {connection.isPending ? (
                  '接続を確認しています。'
                ) : discord ? (
                  <SettingStatus
                    success={discord.connection === 'connected'}
                    label={CONNECTION_LABELS[discord.connection]}
                  />
                ) : (
                  '設定を取得できない'
                )}
              </BotSettingRow>
              <BotSettingRow label='前回の確認'>
                {discord && discord.connection !== 'unchecked' && discord.connection !== 'unconfigured'
                  ? dayjs(discord.fetchedAt).format('YYYY/MM/DD HH:mm:ss')
                  : '未確認'}
              </BotSettingRow>
              <BotSettingRow label='Bot アカウント'>
                {discord?.bot ? `${discord.bot.username} (${discord.bot.id})` : '未確認'}
              </BotSettingRow>
              <BotSettingRow label='通知先チャンネル'>
                {discord?.channel ? `${discord.channel.name} (${discord.channel.id})` : '未確認'}
              </BotSettingRow>
              <BotSettingRow label='送信権限'>
                {discord ? (
                  <SettingStatus
                    success={discord.sendPermission === 'allowed'}
                    label={PERMISSION_LABELS[discord.sendPermission]}
                  />
                ) : (
                  '未確認'
                )}
              </BotSettingRow>
            </dl>
          </section>
          <section>
            <h2 className='mb-2 text-lg font-semibold md:text-xl'>機能の設定</h2>
            <dl>
              <BotSettingRow label='Webhook判定通知'>常時有効</BotSettingRow>
              <BotSettingRow label='X 投稿'>
                {discord ? <SettingFlag enabled={discord.xPostingEnabled} /> : '未確認'}
              </BotSettingRow>
              <BotSettingRow label='Discord 公開投稿'>
                {discord ? <SettingFlag enabled={discord.discordPostingEnabled} /> : '未確認'}
              </BotSettingRow>
            </dl>
          </section>
          <section>
            <div className='mb-2 flex min-h-8 items-center justify-between gap-4'>
              <h2 className='text-lg font-semibold md:text-xl'>Webhook 自動登録</h2>
              {!editing && (
                <Button
                  ref={editButton}
                  variant='outline'
                  size='sm'
                  className='border-card-border'
                  onClick={openEditor}
                >
                  <Pencil className='size-4' />
                  編集
                </Button>
              )}
            </div>
            <dl>
              <BotSettingRow label='HMACシークレット'>
                <SettingFlag enabled={status.data.webhook.configured} configured />
              </BotSettingRow>
              <BotSettingRow label='処理Queue'>
                <SettingFlag enabled={status.data.webhook.queueConfigured} configured />
              </BotSettingRow>
              <JudgeModelRow
                value={selectedModel === null ? status.data.webhook.model : selectedModel}
                editing={editing}
                disabled={configuration.isPending}
                triggerRef={modelTrigger}
                onChange={setSelectedModel}
              />
              <ExtractionModelRow
                value={extractionDraft === null ? status.data.webhook.extractionModel : extractionDraft.value}
                customMode={extractionDraft?.customMode === true}
                error={form.extractionModelError}
                editing={editing}
                disabled={configuration.isPending}
                onChange={(value, customMode) => setExtractionDraft({ value, customMode })}
                models={modelsQuery.data?.models}
                modelsLoading={modelsQuery.isFetching}
                onRefreshModels={() => {
                  void modelsQuery.refetch().then((result) => {
                    if (result.isError) toast.error(modelsErrorMessage, { id: 'admin-bot-models-error' })
                  })
                }}
              />
              {savedEventThresholds && <EventThresholdRows saved={savedEventThresholds} {...thresholdRows} />}
            </dl>
            <h3 className='mt-6 mb-1 text-base font-semibold md:text-lg'>項目別の選択閾値</h3>
            <dl>{savedThresholds && <FieldThresholdRows saved={savedThresholds} {...thresholdRows} />}</dl>
            <Button variant='outline' asChild className='mt-4 border-card-border'>
              <Link to='/admin/webhooks'>
                <Inbox className='size-4' />
                受信履歴
              </Link>
            </Button>
          </section>
        </div>
      )}
      {editing && (
        <footer className='mt-8 flex justify-end gap-2 border-t border-separator pt-4'>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={closeEditor}
            disabled={configuration.isPending}
          >
            キャンセル
          </Button>
          <Button className='bg-brand text-brand-foreground hover:bg-brand/90' disabled={!form.canSave} onClick={save}>
            {configuration.isPending ? '保存中' : '保存'}
          </Button>
        </footer>
      )}
      <BotActionConfirmation
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title='Discordにテスト通知を送信しますか？'
        description='設定されている通知先チャンネルへ、確認用のメッセージを1件送信します。Xへの投稿は行いません。'
        actionLabel='送信する'
        isPending={test.isPending}
        onConfirm={sendTest}
      />
    </BotSettingsLayout>
  )
}
