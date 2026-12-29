import { useAtomValue } from 'jotai'
import type { ReactNode } from 'react'
import { userAtom } from '@/atoms/auth-atom'
import { LoadingFallback } from '@/components/common/loading-fallback'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/use-auth'
import { useErrorToast } from '@/hooks/use-error-toast'

interface BackendSessionGateProps {
  children: ReactNode
}

/**
 * Cookie 認証が必要な画面で、 バックエンド session Cookie が確立するまで
 * 子要素の描画をブロックするゲート。
 *
 * useSuspenseQuery は enabled オプションを持たないため、 Firebase Auth 完了直後に
 * 401 を踏まないよう「Cookie が入るまで render しない」制御をここで行う。
 * 呼び出し側は既に Firebase 認証済みであることを確認済みという前提 (route beforeLoad)。
 */
export const BackendSessionGate = ({ children }: BackendSessionGateProps) => {
  const user = useAtomValue(userAtom)
  const { backendSessionReady, backendSessionState, retryBackendSession } = useAuth()
  const errorMessage = user && backendSessionState.status === 'error' ? backendSessionState.message : null
  useErrorToast(errorMessage, { id: 'backend-session-error' })

  if (errorMessage !== null) {
    return (
      <div className='mx-auto max-w-6xl p-4 space-y-3 text-center'>
        <p className='text-sm text-muted-foreground'>ログイン状態を確立できていません。</p>
        <Button className='bg-brand hover:bg-brand/90 text-brand-foreground' onClick={() => void retryBackendSession()}>
          再試行
        </Button>
      </div>
    )
  }

  if (user === null || !backendSessionReady) {
    return <LoadingFallback />
  }

  return <>{children}</>
}
