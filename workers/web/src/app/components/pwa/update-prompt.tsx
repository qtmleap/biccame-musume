import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { UpdateOverlay, type UpdateOverlayStatus } from '@/components/pwa/update-overlay'
import { Button } from '@/components/ui/button'
import { clearAllCaches } from '@/lib/pwa-cache'

const UPDATE_TOAST_ID = 'pwa-update-prompt'

let dispatchUpdate: (() => void) | null = null
let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | null = null

const triggerUpdate = () => {
  dispatchUpdate?.()
}

export const setUpdateServiceWorker = (fn: (reloadPage?: boolean) => Promise<void>) => {
  updateServiceWorker = fn
}

export const showUpdatePrompt = () => {
  toast('新しいバージョンが利用可能です', {
    id: UPDATE_TOAST_ID,
    description: '更新すると最新版に切り替わります',
    duration: Number.POSITIVE_INFINITY,
    action: (
      <div className='ml-auto flex shrink-0 items-center gap-1'>
        <Button
          type='button'
          size='sm'
          className='min-h-9 bg-brand text-brand-foreground hover:bg-brand/90'
          onClick={triggerUpdate}
        >
          更新
        </Button>
        <Button
          type='button'
          variant='ghost'
          size='icon'
          aria-label='閉じる'
          className='text-muted-foreground'
          onClick={() => toast.dismiss(UPDATE_TOAST_ID)}
        >
          <X aria-hidden='true' />
        </Button>
      </div>
    ),
    classNames: {
      toast: '!bg-card !border-card !rounded-xl !shadow-lg',
      title: '!text-foreground !text-sm !font-medium',
      description: '!text-muted-foreground !text-xs'
    }
  })
}

const isProduction = import.meta.env.MODE === 'production'

export const UpdatePrompt = () => {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<UpdateOverlayStatus>('clearing')

  useEffect(() => {
    dispatchUpdate = () => {
      setStatus('clearing')
      setOpen(true)
      toast.dismiss(UPDATE_TOAST_ID)

      const wait = (ms: number) => new Promise<void>((res) => window.setTimeout(res, ms))

      const applyUpdate = async () => {
        await clearAllCaches().catch(() => {})
        // clearing ステータスのアニメーションを見せる時間
        await wait(1500)

        setStatus('reloading')
        // SW を新バージョンに切り替え (skipWaiting メッセージ送信)。
        // reloadPage=false なので自分でトップへリダイレクトする。
        await updateServiceWorker?.(false).catch(() => {})
        // reloading ステータスのアニメーションを見せる時間
        await wait(1500)
      }

      applyUpdate().finally(() => {
        // サブルートでリロードすると404になるためトップに遷移
        window.location.replace('/')
      })
    }

    if (!isProduction) showUpdatePrompt()

    return () => {
      dispatchUpdate = null
    }
  }, [])

  return <UpdateOverlay open={open} status={status} />
}
