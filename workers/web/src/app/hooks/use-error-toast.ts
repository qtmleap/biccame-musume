import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

export type ErrorToastOptions = {
  /** 同じ id のトーストは増えずに置き換わる。 */
  id?: string
  description?: string
  duration?: number
}

/**
 * 画面の状態として持っているエラーを toast.error で知らせる。
 * 同じ文言が続く間は、再描画や再取得があっても出し直さない。文言か id が変わったとき、
 * または一度消えて（null・undefined・空文字）から再び現れたときに出す。
 */
export const useErrorToast = (
  message: string | null | undefined,
  { id, description, duration }: ErrorToastOptions = {}
) => {
  // 直近に知らせたエラー。エラーが消えたら null に戻す。
  const notified = useRef<string | null>(null)
  useEffect(() => {
    if (!message) {
      notified.current = null
      return
    }
    const key = JSON.stringify([id, message])
    if (notified.current === key) return
    notified.current = key
    toast.error(message, { id, description, duration })
  }, [message, id, description, duration])
}
