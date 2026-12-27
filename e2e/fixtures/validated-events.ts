import { EventSchema } from '@biccame/shared/schemas/event.dto'

/**
 * イベント API のモックを EventSchema で検証し、送信する JSON の形のまま返す。
 * スキーマに必須項目が増えたとき、画面の「要素が見つからない」ではなくモックの不備として読み込み時に失敗させる。
 */
export const validatedEvents = <T>(events: T[]): T[] => {
  for (const [index, event] of events.entries()) {
    const result = EventSchema.safeParse(event)
    if (!result.success) throw new Error(`Invalid event fixture at index ${index}: ${result.error.message}`)
  }
  return events
}
