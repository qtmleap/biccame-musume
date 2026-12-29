import { type ClefModel, ClefModelSchema } from '@biccame/shared/event-detect/clef'
import type { AdminBotModel } from '@biccame/shared/schemas/admin-bot.dto'
import { EXTRACTION_MODEL_PRESETS } from '@biccame/shared/schemas/webhook.dto'
import { RefreshCw } from 'lucide-react'
import type { Ref } from 'react'
import { BotSettingRow } from '@/components/admin/bot-settings-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

/** プルダウンの「カスタム（手入力）」の値。モデルIDとして使えない文字（先頭の _）で、実在の ID と衝突しない。 */
export const CUSTOM_EXTRACTION_MODEL_VALUE = '__custom__'

/** プルダウンの候補。ゲートウェイから取得した一覧を出し、未取得か空なら既定の候補を出す。 */
export const extractionModelOptions = (models: readonly AdminBotModel[] | undefined) => {
  const available: readonly AdminBotModel[] =
    models === undefined || models.length === 0 ? EXTRACTION_MODEL_PRESETS.map((id) => ({ id })) : models
  return available.map(({ id, displayName }) => ({
    id,
    label: displayName && displayName !== id ? `${displayName} (${id})` : id
  }))
}

/** 判定モデルの行。編集中でなければ保存済みのモデル名を文字で表示する。 */
export const JudgeModelRow = ({
  value,
  editing,
  disabled,
  triggerRef,
  onChange
}: {
  value: ClefModel
  editing: boolean
  disabled: boolean
  triggerRef: Ref<HTMLButtonElement>
  onChange: (model: ClefModel) => void
}) => (
  <BotSettingRow label='判定モデル' className='sm:items-center'>
    {editing ? (
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(selected) => {
          const model = ClefModelSchema.safeParse(selected)
          if (model.success) onChange(model.data)
        }}
      >
        <SelectTrigger ref={triggerRef} aria-label='判定モデル' className='w-40'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ClefModelSchema.options.map((model) => (
            <SelectItem key={model} value={model}>
              {model}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : (
      value
    )}
  </BotSettingRow>
)

const ERROR_ID = 'extraction-model-error'

/** 抽出・タイトルモデルの行。編集中でなければ保存済みのモデルIDを文字で表示する。編集中は候補（ゲートウェイの一覧か既定の候補）から選ぶか、カスタムでモデルIDを手入力する。 */
export const ExtractionModelRow = ({
  value,
  customMode,
  error,
  editing,
  disabled,
  onChange,
  models,
  modelsLoading,
  onRefreshModels
}: {
  value: string
  customMode: boolean
  error: string | undefined
  editing: boolean
  disabled: boolean
  onChange: (value: string, customMode: boolean) => void
  models?: readonly AdminBotModel[]
  modelsLoading?: boolean
  onRefreshModels?: () => void
}) => {
  if (!editing) return <BotSettingRow label='抽出・タイトルモデル'>{value}</BotSettingRow>
  const options = extractionModelOptions(models)
  const isKnownModel = (id: string) => options.some((option) => option.id === id)
  // 保存済みの値が候補に無ければ、操作していなくてもカスタムとして出す。
  const custom = customMode || !isKnownModel(value)
  return (
    <BotSettingRow
      label='抽出・タイトルモデル'
      className='py-2 sm:items-start'
      labelClassName='sm:flex sm:h-9 sm:items-center'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <div className='flex max-w-full items-center gap-2'>
          <Select
            value={custom ? CUSTOM_EXTRACTION_MODEL_VALUE : value}
            disabled={disabled}
            onValueChange={(selected) => {
              if (selected === CUSTOM_EXTRACTION_MODEL_VALUE) onChange(value, true)
              else if (isKnownModel(selected)) onChange(selected, false)
            }}
          >
            <SelectTrigger aria-label='抽出・タイトルモデル' className='w-auto max-w-sm min-w-56'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_EXTRACTION_MODEL_VALUE}>カスタム（手入力）</SelectItem>
            </SelectContent>
          </Select>
          {onRefreshModels && (
            <Button
              type='button'
              variant='outline'
              size='icon'
              className='border-card-border'
              aria-label='モデル一覧を再取得'
              title='モデル一覧を再取得'
              disabled={disabled || modelsLoading === true}
              onClick={onRefreshModels}
            >
              <RefreshCw className={cn('size-4', modelsLoading && 'animate-spin')} aria-hidden='true' />
            </Button>
          )}
        </div>
        {custom && (
          <Input
            type='text'
            autoComplete='off'
            spellCheck={false}
            aria-label='カスタム抽出・タイトルモデルID'
            aria-invalid={error !== undefined}
            aria-describedby={error === undefined ? undefined : ERROR_ID}
            placeholder='例: claude-sonnet-5-7'
            value={value}
            disabled={disabled}
            // 入力中の値が候補と一致しても入力欄が消えないよう、カスタムのままにする。
            onChange={(event) => onChange(event.target.value, true)}
            className='h-9 w-full max-w-sm font-mono text-sm'
          />
        )}
      </div>
      {error !== undefined && (
        <p id={ERROR_ID} role='alert' className='mt-1 text-sm font-normal text-destructive'>
          {error}
        </p>
      )}
    </BotSettingRow>
  )
}
