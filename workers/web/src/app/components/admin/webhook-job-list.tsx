import type { WebhookJob } from '@biccame/shared/schemas/webhook.dto'
import { useNavigate } from '@tanstack/react-router'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowDown, ArrowUp, ArrowUpDown, Bot, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import {
  changeWebhookFilterAtom,
  cycleWebhookConfidenceSort,
  type WebhookFilter,
  webhookColumnAriaSort,
  webhookFilterAtom
} from '@/atoms/webhook-filter-atom'
import {
  nextWebhookPagination,
  previousWebhookPagination,
  webhookPaginationAtom
} from '@/atoms/webhook-pagination-atom'
import { BotSettingsLayout } from '@/components/admin/bot-settings-layout'
import { WebhookFilterToolbar } from '@/components/admin/webhook-filter-toolbar'
import { WebhookJobCard } from '@/components/admin/webhook-job-card'
import { webhookPostStatusIsTentative, webhookPostStatusTentativeReason } from '@/components/admin/webhook-labels'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAdminBotStatus } from '@/hooks/use-admin-bot'
import { useAdminWebhookJobs } from '@/hooks/use-admin-webhooks'
import { useCharacters } from '@/hooks/use-characters'
import { useErrorToast } from '@/hooks/use-error-toast'
import { cn } from '@/lib/utils'

const SKELETON_KEYS = ['s1', 's2', 's3', 's4', 's5', 's6'] as const

/** 精度の並べ替えボタンのアイコン。並べ替えの軸が精度でなければ上下の矢印、精度なら向きを示す。 */
const confidenceSortIcon = (filter: Pick<WebhookFilter, 'sort' | 'order'>) => {
  if (filter.sort !== 'confidence') return ArrowUpDown
  return filter.order === 'desc' ? ArrowDown : ArrowUp
}

/** 精度の並べ替えボタンを押したときの次の並びの説明。既定 → 高い順 → 低い順 → 既定 と巡回する。 */
const confidenceSortHint = (filter: Pick<WebhookFilter, 'sort' | 'order'>): string => {
  if (filter.sort !== 'confidence') return '精度の高い順に並べ替え'
  return filter.order === 'desc' ? '精度の低い順に並べ替え' : '日時の新しい順に戻す'
}

export const WebhookJobList = () => {
  const navigate = useNavigate()
  // ページ位置は詳細へ移動して戻っても、再読み込みしても保つ（タブ単位で保存）。
  const [{ cursor, previousCursors }, setPagination] = useAtom(webhookPaginationAtom)
  // 絞り込み・並べ替えも同じく保つ。変更はページ位置のリセットとセットで行う（changeWebhookFilterAtom）。
  const filter = useAtomValue(webhookFilterAtom)
  const changeFilter = useSetAtom(changeWebhookFilterAtom)
  const jobs = useAdminWebhookJobs(cursor, filter)
  useErrorToast(jobs.isError ? '受信履歴を取得できませんでした。更新から再試行できます。' : undefined, {
    id: 'webhook-job-list-error'
  })
  const { data: characters } = useCharacters()
  const { data: botStatus } = useAdminBotStatus()
  // 一覧の未確定は投稿状態（status）の確信度なので、status の項目別しきい値で見る。
  // しきい値を取得できるまで（読み込み中・エラー）は通常の見た目にする。
  const statusThreshold = botStatus?.webhook.fieldThresholds.status

  const SortIcon = confidenceSortIcon(filter)

  const isTentative = (job: WebhookJob) =>
    statusThreshold !== undefined && job.status !== 'ignored' && webhookPostStatusIsTentative(job, statusThreshold)
  const tentativeReason = statusThreshold === undefined ? undefined : webhookPostStatusTentativeReason(statusThreshold)

  const nextPage = () => {
    const nextCursor = jobs.data?.nextCursor
    if (!nextCursor) return
    setPagination((previous) => nextWebhookPagination(previous, nextCursor))
  }

  const previousPage = () => {
    setPagination(previousWebhookPagination)
  }

  const currentPage = previousCursors.length + 1

  return (
    <BotSettingsLayout
      title='Webhook 受信履歴'
      actions={
        <>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={() => jobs.refetch()}
            disabled={jobs.isFetching}
          >
            <RefreshCw className={cn('size-4', jobs.isFetching && 'animate-spin')} />
            更新
          </Button>
          <Button variant='outline' className='border-card-border' onClick={() => navigate({ to: '/admin/bot' })}>
            <Bot className='size-4' />
            Bot設定
          </Button>
        </>
      }
    >
      <div aria-live='polite' className='text-sm'>
        {jobs.isPending && <p className='sr-only'>受信履歴を取得しています。</p>}
      </div>
      <WebhookFilterToolbar filter={filter} changeFilter={changeFilter} characters={characters} />
      <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
        <p className='text-xs text-muted-foreground tabular-nums'>
          {jobs.data !== undefined ? `${jobs.data.jobs.length} 件 · ${currentPage} ページ` : `${currentPage} ページ`}
        </p>
        <div className='flex items-center gap-1.5'>
          <span className='text-xs text-muted-foreground'>並べ替え</span>
          {/* 押すたびに 既定 → 精度の高い順 → 精度の低い順 → 既定 と巡回する。 */}
          <Button
            variant='ghost'
            size='sm'
            data-control='confidence-sort'
            data-sort={webhookColumnAriaSort(filter, 'confidence')}
            aria-pressed={filter.sort === 'confidence'}
            title={confidenceSortHint(filter)}
            onClick={() => changeFilter(cycleWebhookConfidenceSort)}
            className='flex h-8 w-fit items-center gap-1 px-2 font-medium aria-pressed:bg-brand/10 aria-pressed:text-link-foreground'
          >
            精度
            <SortIcon className='size-4' aria-hidden='true' />
          </Button>
        </div>
      </div>
      {jobs.isPending && (
        <ul aria-hidden='true' className='grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3'>
          {SKELETON_KEYS.map((key) => (
            <li
              key={key}
              className='flex flex-col gap-2 rounded-xl border border-zinc-200 bg-card p-3 dark:border-card-border'
            >
              <div className='flex items-center justify-between gap-2'>
                <div className='flex items-center gap-2'>
                  <Skeleton className='size-8 rounded-full' />
                  <div className='space-y-1'>
                    <Skeleton className='h-3.5 w-24' />
                    <Skeleton className='h-3 w-32' />
                  </div>
                </div>
                <Skeleton className='h-5 w-12 rounded-full' />
              </div>
              <div className='space-y-1'>
                <Skeleton className='h-3.5 w-full' />
                <Skeleton className='h-3.5 w-4/5' />
              </div>
              <div className='flex items-center justify-between border-t border-separator pt-2'>
                <Skeleton className='h-6 w-36' />
                <Skeleton className='h-6 w-12' />
              </div>
            </li>
          ))}
        </ul>
      )}
      {jobs.data?.jobs.length === 0 && (
        <div
          data-slot='webhook-job-empty'
          className='rounded-xl border border-dashed border-card-border bg-card/50 px-6 py-10 text-center text-sm text-muted-foreground'
        >
          {/* 判定の絞り込みは走査の上限で打ち切ることがあり、先が残っていれば0件でも続きを探せる。 */}
          {jobs.data.nextCursor === null
            ? '受信履歴はありません。'
            : 'この範囲には条件に合う履歴がありません。「次へ」で続きを検索できます。'}
        </div>
      )}
      {jobs.data !== undefined && jobs.data.jobs.length > 0 && (
        <ul
          aria-label='Webhook 受信履歴'
          data-slot='webhook-job-list'
          className='grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3'
        >
          {jobs.data.jobs.map((job) => (
            <li key={job.postId} className='min-w-0'>
              <WebhookJobCard
                job={job}
                characters={characters}
                tentative={isTentative(job)}
                tentativeReason={tentativeReason}
              />
            </li>
          ))}
        </ul>
      )}
      <div className='mt-5 flex items-center justify-between gap-4'>
        <p className='text-sm text-muted-foreground tabular-nums'>{currentPage} ページ</p>
        <div className='flex items-center gap-2'>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={previousPage}
            disabled={previousCursors.length === 0 || jobs.isFetching}
          >
            <ChevronLeft className='size-4' />
            前へ
          </Button>
          <Button
            variant='outline'
            className='border-card-border'
            onClick={nextPage}
            disabled={!jobs.data?.nextCursor || jobs.isFetching}
          >
            次へ
            <ChevronRight className='size-4' />
          </Button>
        </div>
      </div>
    </BotSettingsLayout>
  )
}
