import { EXTRACTION_MODEL_PRESETS } from '@biccame/shared/schemas/webhook.dto'
import { BotSettingRow } from '@/components/admin/bot-settings-layout'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** プルダウンの「カスタム（手入力）」の値。モデルIDとして使えない文字（先頭の _）で、実在の ID と衝突しない。 */
export const CUSTOM_EXTRACTION_MODEL_VALUE = '__custom__'

export const isPresetExtractionModel = (value: string): boolean =>
  EXTRACTION_MODEL_PRESETS.some((preset) => preset === value)

const NOTE_ID = 'extraction-model-note'
const ERROR_ID = 'extraction-model-error'

/** 抽出・タイトルモデルの編集行。プリセットから選ぶか、カスタムでモデルIDを手入力する。 */
export const ExtractionModelRow = ({
  value,
  customMode,
  error,
  disabled,
  onChange
}: {
  value: string
  customMode: boolean
  error: string | undefined
  disabled: boolean
  onChange: (value: string, customMode: boolean) => void
}) => {
  // 保存済みの値がプリセット以外なら、操作していなくてもカスタムとして出す。
  const custom = customMode || !isPresetExtractionModel(value)
  return (
    <BotSettingRow
      label='抽出・タイトルモデル'
      className='py-2 sm:items-start'
      labelClassName='sm:flex sm:h-9 sm:items-center'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={custom ? CUSTOM_EXTRACTION_MODEL_VALUE : value}
          disabled={disabled}
          onValueChange={(selected) => {
            if (selected === CUSTOM_EXTRACTION_MODEL_VALUE) onChange(value, true)
            else if (isPresetExtractionModel(selected)) onChange(selected, false)
          }}
        >
          <SelectTrigger aria-label='抽出・タイトルモデル' className='w-56'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EXTRACTION_MODEL_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset}>
                {preset}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_EXTRACTION_MODEL_VALUE}>カスタム（手入力）</SelectItem>
          </SelectContent>
        </Select>
        {custom && (
          <Input
            type='text'
            autoComplete='off'
            spellCheck={false}
            aria-label='カスタム抽出・タイトルモデルID'
            aria-invalid={error !== undefined}
            aria-describedby={error === undefined ? NOTE_ID : `${ERROR_ID} ${NOTE_ID}`}
            placeholder='例: claude-sonnet-5-7'
            value={value}
            disabled={disabled}
            // 入力中の値がプリセットと一致しても入力欄が消えないよう、カスタムのままにする。
            onChange={(event) => onChange(event.target.value, true)}
            className='h-9 w-full max-w-sm font-mono text-sm'
          />
        )}
      </div>
      <p id={NOTE_ID} className='mt-1 text-sm font-normal leading-relaxed text-muted-foreground'>
        投稿からのイベント抽出とタイトル生成に使うモデルIDです。プリセット以外の新モデルも「カスタム」から指定できます。
      </p>
      {error !== undefined && (
        <p id={ERROR_ID} role='alert' className='mt-1 text-sm font-normal text-destructive'>
          {error}
        </p>
      )}
    </BotSettingRow>
  )
}
