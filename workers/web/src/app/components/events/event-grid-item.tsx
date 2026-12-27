import type { Event } from '@biccame/shared/schemas/event.dto'
import type { StoreKey } from '@biccame/shared/schemas/store.dto'
import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { Calendar, Package, Store } from 'lucide-react'
import { motion } from 'motion/react'
import { EventCharacterBadge } from '@/components/events/event-character-badge'
import { Badge } from '@/components/ui/badge'
import { getStickerRotation, STICKER_HOVER_TRANSITION, STICKER_SHADOW_DENSE, STICKER_TAPES } from '@/lib/sticker'
import { cn } from '@/lib/utils'
import { EVENT_CATEGORY_LABELS, EVENT_LABELS, STORE_NAME_LABELS } from '@/locales/app.content'
import { CATEGORY_BADGE, STATUS_BADGE } from '@/locales/component'

type EventGridItemProps = {
  event: Event
  index?: number
  /** ステータス・条件バッジを隠し、終了時の grayscale を無効化する */
  compact?: boolean
}

/**
 * 終了間近のイベントの背景色を計算する
 * 開催期間の進捗率に応じて色が変わる
 * @returns 背景色のクラス名（終了間近でない場合はundefined）
 */
const getEndingSoonBackground = (event: Event): string | undefined => {
  const currentTime = dayjs()
  const startDate = dayjs(event.startDate)
  const endDate = event.endDate ? dayjs(event.endDate).endOf('day') : null

  // 最終日は終日有効。開始からの進捗に関係なく最も強い色にする
  if (event.status === 'last_day') return 'bg-destructive/15'
  if (!endDate) return undefined
  if (event.endedAt != null) return undefined
  if (currentTime.isAfter(endDate)) return undefined
  if (currentTime.isBefore(startDate)) return undefined

  const totalDuration = endDate.diff(startDate)
  const elapsed = currentTime.diff(startDate)
  const progress = elapsed / totalDuration

  if (progress >= 0.95) return 'bg-destructive/15'
  if (progress >= 0.85) return 'bg-destructive/10'
  if (progress >= 0.7) return 'bg-warning/10'
  return undefined
}

/**
 * イベントグリッドアイテム
 */
export const EventGridItem = ({ event, index = 0, compact = false }: EventGridItemProps) => {
  const rotationDeg = getStickerRotation(index, undefined, 'dense')
  const tape = STICKER_TAPES[index % STICKER_TAPES.length]

  const isEnded = event.status === 'ended'
  const endingSoonBg = getEndingSoonBackground(event)
  const dimEnded = isEnded && !compact

  return (
    <motion.div className='h-full' style={{ filter: STICKER_SHADOW_DENSE }}>
      <motion.div
        className='h-full'
        style={{ rotate: rotationDeg }}
        whileTap={{ scale: 0.97 }}
        transition={STICKER_HOVER_TRANSITION}
      >
        <Link
          to='/events/$uuid'
          params={{ uuid: event.uuid }}
          className={cn(
            'relative block rounded-xl p-2.5 md:p-3 border border-zinc-200 dark:border-card-border hover:border-brand/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand h-full',
            dimEnded ? 'opacity-50 grayscale bg-card' : endingSoonBg || 'bg-card'
          )}
        >
          {tape && (
            <div aria-hidden className={cn('absolute rounded-sm', tape.position, tape.size, tape.color, tape.angle)} />
          )}
          <div data-event-heading className='mb-1 md:mb-2'>
            <div className='flex-1 min-w-0'>
              <div className='mb-1 md:mb-1.5 flex items-start justify-between gap-1.5'>
                <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
                  {CATEGORY_BADGE[event.category](EVENT_CATEGORY_LABELS[event.category])}
                  <EventCharacterBadge event={event} />
                </div>
                {!compact && (
                  <span data-status-badge className='flex shrink-0'>
                    {STATUS_BADGE[event.status]()}
                  </span>
                )}
              </div>
              <h3 className='text-sm leading-5 md:text-base md:leading-6 font-semibold text-foreground line-clamp-2 break-words'>
                {event.title}
              </h3>
              <div className='mt-1 flex flex-col gap-1 text-[13px] leading-5 text-muted-foreground'>
                <span className='flex flex-wrap items-center gap-1'>
                  <Calendar className='size-3.5' />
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
                    <span className='flex flex-wrap items-center gap-1'>
                      <Store className='size-3.5' />
                      {event.stores.length === 1
                        ? STORE_NAME_LABELS[event.stores[0] as StoreKey]
                        : `${event.stores.length}店舗`}
                    </span>
                  )}
                  {event.limitedQuantity && !event.conditions.some((c) => c.type === 'everyone') && (
                    <span className='flex flex-wrap items-center gap-1'>
                      <Package className='size-3.5' />
                      限定{event.limitedQuantity}個
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {!compact && event.conditions.some((c) => c.type !== 'everyone') && (
            <div className='mt-1 md:mt-2 flex flex-wrap gap-1'>
              {event.conditions.map((condition) => {
                if (condition.type === 'everyone') return null
                return (
                  <Badge key={`${event.uuid}-${condition.type}`} variant='secondary'>
                    {condition.type === 'purchase' && `${condition.purchaseAmount?.toLocaleString()}円以上購入`}
                    {condition.type === 'charge' &&
                      (condition.chargeAmount === undefined
                        ? '入金・チャージ'
                        : `${condition.chargeAmount.toLocaleString('ja-JP')}円以上入金`)}
                    {condition.type === 'first_come' && EVENT_LABELS.firstCome}
                    {condition.type === 'lottery' && EVENT_LABELS.lottery}
                  </Badge>
                )
              })}
            </div>
          )}
        </Link>
      </motion.div>
    </motion.div>
  )
}
