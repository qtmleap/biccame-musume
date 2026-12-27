import type { Event } from '@biccame/shared/schemas/event.dto'
import type { StoreKey } from '@biccame/shared/schemas/store.dto'
import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { Calendar, Copy, ExternalLink, Package, Pencil, Store, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { STICKER_HOVER_TRANSITION, STICKER_SHADOW_SM, STICKER_TAPES } from '@/lib/sticker'
import { cn } from '@/lib/utils'
import { EVENT_LIST_LABELS, STORE_NAME_LABELS } from '@/locales/app.content'
import { STATUS_BADGE } from '@/locales/component'

type EventCardProps = {
  event: Event
  index: number
  onDelete: (id: string) => void
  isAuthenticated: boolean
}

/**
 * 管理者イベント一覧の 1 枚分のカード。
 * 詳細リンク + (認証時は) コピー / 編集 / 削除ボタン群を持つ。
 */
export const EventCard = ({ event, index, onDelete, isAuthenticated }: EventCardProps) => {
  // 終了バッジと見た目がずれないよう、バッジと同じ status で判定する。
  const isEnded = event.status === 'ended'
  const tape = STICKER_TAPES[index % STICKER_TAPES.length]

  return (
    <motion.div className='h-full' style={{ filter: STICKER_SHADOW_SM }}>
      <motion.div
        className='h-full'
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.98 }}
        transition={STICKER_HOVER_TRANSITION}
      >
        <div
          className={cn(
            'relative border-card rounded-xl p-3 flex flex-col h-full border border-zinc-200 dark:border-card-border',
            // 終了は面とテープの色だけで示す。カード全体を薄くすると、文字のコントラストが落ち、操作ボタンも無効に見える。
            isEnded ? 'bg-[color-mix(in_oklab,var(--card),var(--muted))]' : 'bg-card'
          )}
        >
          {tape && (
            <div
              aria-hidden
              className={cn(
                'absolute rounded-sm',
                tape.position,
                tape.size,
                isEnded ? 'bg-zinc-300/80 dark:bg-zinc-600/80' : tape.color,
                tape.angle
              )}
            />
          )}
          <div className='mb-2 flex items-start justify-between gap-3'>
            <div className='flex-1 min-w-0'>
              <h3 className='text-base font-semibold text-foreground line-clamp-2'>{event.title}</h3>
              <div className='mt-1 flex flex-col gap-1 text-xs text-muted-foreground'>
                <span className='flex items-center gap-1'>
                  <Calendar className='size-3' />
                  <span>{dayjs(event.startDate).format('YYYY/MM/DD')}</span>
                  {event.endDate ? (
                    <>
                      <span>〜</span>
                      <span>{dayjs(event.endDate).format('YYYY/MM/DD')}</span>
                    </>
                  ) : (
                    <span>〜なくなり次第終了</span>
                  )}
                </span>
                <div className='flex flex-wrap items-center gap-2'>
                  {event.stores && event.stores.length > 0 && (
                    <span className='flex items-center gap-1'>
                      <Store className='size-3' />
                      {event.stores.length === 1
                        ? STORE_NAME_LABELS[event.stores[0] as StoreKey]
                        : `${event.stores.length}店舗`}
                    </span>
                  )}
                  {event.limitedQuantity && !event.conditions.some((c) => c.type === 'everyone') && (
                    <span className='flex items-center gap-1'>
                      <Package className='size-3' />
                      限定{event.limitedQuantity}個
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className='flex shrink-0 flex-col items-end gap-1'>
              {STATUS_BADGE[event.status]()}
              {!event.isVerified && <Badge variant='outline'>{EVENT_LIST_LABELS.verification.unverified}</Badge>}
            </div>
          </div>

          {/* アクション。カード幅が 4 個を 1 行に収められないとき（320〜390px や 3 列表示）は 2 列に折り返す。 */}
          <div className='@container mt-auto'>
            <div className={cn('gap-2', isAuthenticated ? 'grid grid-cols-2 @xs:flex' : 'flex')}>
              <Button size='sm' variant='outline' className='border-card-border @xs:mr-auto' asChild>
                <Link to='/events/$uuid' params={{ uuid: event.uuid }}>
                  <ExternalLink className='size-3' />
                  詳細
                </Link>
              </Button>
              {isAuthenticated && (
                <>
                  <Button size='sm' variant='outline' className='border-card-border' asChild>
                    <Link to='/admin/events/new' search={{ from: event.uuid }} aria-label='コピーして新規作成'>
                      <Copy className='size-3' />
                      コピー
                    </Link>
                  </Button>
                  <Button size='sm' variant='outline' className='border-card-border' asChild>
                    <Link to='/admin/events/$uuid/edit' params={{ uuid: event.uuid }}>
                      <Pencil className='size-3' />
                      編集
                    </Link>
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        size='sm'
                        variant='outline'
                        // outline の共通ルール（index.css）が文字色を上書きするため、赤は important で指定する。塗りの赤は確認ダイアログだけに使う。
                        className='border-card-border text-link-foreground! hover:bg-destructive/10!'
                      >
                        <Trash2 className='size-3' />
                        削除
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>イベントを削除しますか？</AlertDialogTitle>
                        <AlertDialogDescription>この操作は取り消せません。</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>キャンセル</AlertDialogCancel>
                        <AlertDialogAction variant='destructive' onClick={() => onDelete(event.uuid)}>
                          削除する
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}
