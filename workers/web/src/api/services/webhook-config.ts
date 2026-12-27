import type { Bindings } from '@api/types/bindings'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { resolveFieldThresholds, StoredFieldThresholdsSchema } from '@biccame/shared/event-detect/detection'
import { DEFAULT_ITEM_COUNT_THRESHOLD } from '@biccame/shared/event-detect/extraction'
import { EventThresholdsSchema } from '@biccame/shared/schemas/admin-bot.dto'
import {
  DEFAULT_EXTRACTION_MODEL,
  type ExtractionModel,
  ExtractionModelSchema
} from '@biccame/shared/schemas/webhook.dto'
import { z } from 'zod'

const ProbabilitySchema = z.coerce.number().min(0).max(1)
const ConfigSchema = z
  .object({
    model: ClefModelSchema.default('clef'),
    extractionModel: ExtractionModelSchema.default(DEFAULT_EXTRACTION_MODEL),
    eventThreshold: ProbabilitySchema.positive().default(0.9),
    ignoreThreshold: ProbabilitySchema.default(0.5),
    choiceThreshold: ProbabilitySchema.positive().default(0.9),
    // 件数監査だけのしきい値。保存値（KV）では変えず、環境変数でのみ調整する。
    itemCountThreshold: ProbabilitySchema.positive().default(DEFAULT_ITEM_COUNT_THRESHOLD)
  })
  .refine((value) => value.ignoreThreshold < value.eventThreshold)

export const EVENT_DETECTION_MODEL_KEY = 'settings:event-detection:model'
/** 配布物の抽出とタイトル生成に使う Claude モデルの保存先。保存されていれば環境変数より優先する。 */
export const EVENT_EXTRACTION_MODEL_KEY = 'settings:event-detection:extraction-model'
/** 項目別しきい値（保存した値の JSON。旧 8 項目は必須、後から足した 4 項目は任意）の保存先。モデルのキーとは別に持つ。 */
export const EVENT_DETECTION_FIELD_THRESHOLDS_KEY = 'settings:event-detection:field-thresholds'
/** 登録・必須項目の選択・対象外の3つのしきい値（JSON）の保存先。保存されていれば環境変数より優先する。 */
export const EVENT_DETECTION_THRESHOLDS_KEY = 'settings:event-detection:thresholds'

/** 不正な JSON は例外にせず undefined（スキーマ違反と同じ扱い）にする。 */
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 有効な保存値を環境変数より優先する。壊れた保存値は内容を出さず、環境変数の値に戻す。 */
const extractionModelCandidate = (env: Bindings, stored: string | null): string | undefined => {
  const parsed = ExtractionModelSchema.safeParse(stored)
  if (stored !== null && !parsed.success) {
    console.warn('Invalid stored event extraction model; using environment configuration')
  }
  return parsed.success ? parsed.data : env.EVENT_EXTRACTION_MODEL
}

/** 抽出モデルだけを読む（保存済みの判定から再開した候補のタイトル生成と、抽出モデルを送らない保存で使う）。 */
export const resolveExtractionModel = async (env: Bindings): Promise<ExtractionModel> => {
  const stored = await env.BICCAME_MUSUME_EVENTS.get(EVENT_EXTRACTION_MODEL_KEY, 'text')
  const result = ExtractionModelSchema.default(DEFAULT_EXTRACTION_MODEL).safeParse(
    extractionModelCandidate(env, stored)
  )
  if (!result.success) throw new Error('Invalid event detection configuration')
  return result.data
}

export const detectionConfiguration = async (env: Bindings) => {
  const [stored, storedThresholds, storedEventThresholds, storedExtractionModel] = await Promise.all([
    env.BICCAME_MUSUME_EVENTS.get(EVENT_DETECTION_MODEL_KEY, 'text'),
    env.BICCAME_MUSUME_EVENTS.get(EVENT_DETECTION_FIELD_THRESHOLDS_KEY, 'text'),
    env.BICCAME_MUSUME_EVENTS.get(EVENT_DETECTION_THRESHOLDS_KEY, 'text'),
    env.BICCAME_MUSUME_EVENTS.get(EVENT_EXTRACTION_MODEL_KEY, 'text')
  ])
  const model = ClefModelSchema.safeParse(stored)
  if (stored !== null && !model.success) {
    console.warn('Invalid stored event detection model; using environment configuration')
  }
  // 3つのしきい値は保存値が環境変数より優先。壊れた保存値は内容を出さず、環境変数の値に戻す。
  const eventThresholds =
    storedEventThresholds === null ? undefined : EventThresholdsSchema.safeParse(parseJson(storedEventThresholds))
  if (eventThresholds !== undefined && !eventThresholds.success) {
    console.warn('Invalid stored event detection thresholds; using environment configuration')
  }
  const parsed = ConfigSchema.safeParse({
    model: model.success ? model.data : env.EVENT_DETECTION_MODEL,
    extractionModel: extractionModelCandidate(env, storedExtractionModel),
    eventThreshold: eventThresholds?.success ? eventThresholds.data.eventThreshold : env.EVENT_DETECTION_THRESHOLD,
    ignoreThreshold: eventThresholds?.success
      ? eventThresholds.data.ignoreThreshold
      : env.EVENT_DETECTION_IGNORE_THRESHOLD,
    choiceThreshold: eventThresholds?.success
      ? eventThresholds.data.choiceThreshold
      : env.EVENT_DETECTION_CHOICE_THRESHOLD,
    itemCountThreshold: env.EVENT_DETECTION_ITEM_COUNT_THRESHOLD
  })
  if (!parsed.success) throw new Error('Invalid event detection configuration')
  // 未保存なら既定値（上書き後の有効な choiceThreshold から決まる）。保存値が壊れていても保存内容は出さず、既定値に戻す。
  // 旧9項目（旧 8 項目 + single_event）の保存値から廃止したsingle_eventだけを削除する。他の項目は保持する。
  const legacy = StoredFieldThresholdsSchema.extend({ single_event: z.number().positive().max(1) }).safeParse(
    storedThresholds === null ? undefined : parseJson(storedThresholds)
  )
  const migrated = legacy.success
    ? (() => {
        const { single_event: _removed, ...fields } = legacy.data
        return fields
      })()
    : undefined
  // 保存は管理APIが新形式で行う。読み取り時には書かず、KVの古い読み取りで直近の設定を上書きしない。
  // 旧 8 項目だけの保存値も読める。足りない項目（後から足した 4 項目）は既定値にして、状態には常に全項目を返す。
  const thresholds =
    storedThresholds === null
      ? undefined
      : StoredFieldThresholdsSchema.safeParse(migrated === undefined ? parseJson(storedThresholds) : migrated)
  if (thresholds !== undefined && !thresholds.success) {
    console.warn('Invalid stored event detection field thresholds; using defaults')
  }
  const fieldThresholds = resolveFieldThresholds(
    parsed.data.choiceThreshold,
    thresholds?.success ? thresholds.data : undefined
  )
  return { ...parsed.data, fieldThresholds }
}

export const webhookConfiguration = async (env: Bindings) => ({
  ...(await detectionConfiguration(env)),
  configured: Boolean(env.WEBHOOK_SECRET_KEY?.trim()),
  queueConfigured: env.EVENT_DETECTION_QUEUE !== undefined
})
