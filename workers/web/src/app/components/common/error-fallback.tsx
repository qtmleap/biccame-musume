import { useQueryErrorResetBoundary } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import { AlertCircle, Home, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'

type ErrorFallbackProps = {
  // TanStack Router 1.170.46 以降、errorComponent に渡る error は unknown 型
  error: unknown
  reset?: () => void
}

/**
 * エラーフォールバックコンポーネント
 * ErrorBoundaryで使用される
 */
export const ErrorFallback = ({ error, reset }: ErrorFallbackProps) => {
  const router = useRouter()
  const { reset: resetQueryErrors } = useQueryErrorResetBoundary()
  const message = error instanceof Error ? error.message : String(error)

  const handleReset = () => {
    // 先に React Query のエラーを解除しないと、再描画時に再取得されず同じエラーが投げ直される。
    resetQueryErrors()
    reset?.()
    router.invalidate()
  }

  return (
    <div className='min-h-[60vh] flex items-center justify-center px-4'>
      <div className='max-w-2xl mx-auto text-center space-y-6'>
        {/* エラーアイコン */}
        <div className='flex justify-center'>
          <AlertCircle className='size-16 text-destructive' />
        </div>

        {/* エラーメッセージ */}
        <div>
          <h1 className='text-3xl font-bold text-foreground mb-4'>エラーが発生しました</h1>
          <p className='text-muted-foreground text-lg mb-2'>申し訳ございません。予期しないエラーが発生しました。</p>
          {import.meta.env.DEV && (
            <div className='mt-4 p-4 bg-destructive/10 border border-destructive/30 rounded-lg text-left'>
              <p className='text-sm font-mono text-destructive break-all'>{message}</p>
            </div>
          )}
        </div>

        {/* アクション */}
        <div className='flex flex-col sm:flex-row gap-4 justify-center items-center pt-4'>
          <Button onClick={handleReset} size='lg' className='bg-brand hover:bg-brand/90 text-brand-foreground'>
            <RefreshCw className='mr-2 size-5' />
            再読み込み
          </Button>
          <Button asChild variant='outline' size='lg'>
            {/* エラー境界は遷移で解除されるが、React Query のエラーは残り遷移先で投げ直されるため、ここで解除する。 */}
            <Link to='/' onClick={resetQueryErrors}>
              <Home className='mr-2 size-5' />
              トップページに戻る
            </Link>
          </Button>
        </div>
      </div>
    </div>
  )
}
