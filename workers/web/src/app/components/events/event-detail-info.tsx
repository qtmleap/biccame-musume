import { isSpecialCharacter, resolveEventCharacters } from '@biccame/shared/domain/event-character'
import type { Event, EventDetail } from '@biccame/shared/schemas/event.dto'
import type { StoreKey } from '@biccame/shared/schemas/store.dto'
import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { Calendar, Gift, Link2, Package, Store, UserRound } from 'lucide-react'
import { motion } from 'motion/react'
import { DURATION } from '@/lib/motion'
import {
  CHARACTER_NAME_LABELS,
  EVENT_LABELS,
  REFERENCE_URL_TYPE_LABELS_LONG,
  SPECIAL_CHARACTER_LABELS,
  STORE_NAME_LABELS
} from '@/locales/app.content'

export type EventDetailInfoProps = {
  event: EventDetail
}

/**
 * 条件の詳細テキストを取得
 */
const getConditionDetail = (condition: Event['conditions'][0]): string => {
  switch (condition.type) {
    case 'purchase':
      return `${(condition.purchaseAmount ?? 0).toLocaleString()}円以上購入`
    case 'charge':
      return condition.chargeAmount === undefined
        ? '入金・チャージ'
        : `${condition.chargeAmount.toLocaleString('ja-JP')}円以上入金`
    case 'first_come':
      return condition.quantity
        ? EVENT_LABELS.firstComeWithCount.replace('{count}', condition.quantity.toString())
        : EVENT_LABELS.firstCome
    case 'lottery':
      return condition.quantity
        ? EVENT_LABELS.lotteryWithCount.replace('{count}', condition.quantity.toString())
        : EVENT_LABELS.lottery
    case 'everyone':
      return EVENT_LABELS.everyone
  }
}

/**
 * 開催期間セクション
 */
const EventPeriodSection = ({ event }: { event: Event }) => {
  const startDate = dayjs(event.startDate)
  const endDate = event.endedAt ? dayjs(event.endedAt) : event.endDate ? dayjs(event.endDate) : null

  return (
    <div className='flex items-start gap-3'>
      <Calendar className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
      <div className='min-w-0 flex-1'>
        <p className='text-xs font-medium text-muted-foreground'>開催期間</p>
        <p className='text-sm text-foreground'>
          {startDate.format('YYYY年M月D日')}
          {endDate ? ` 〜 ${endDate.format('YYYY年M月D日')}` : ' 〜 なくなり次第終了'}
        </p>
        {event.endedAt && (
          <p className='text-xs text-muted-foreground mt-0.5'>
            実際の終了: {dayjs(event.endedAt).format('YYYY年M月D日')}
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * 対象店舗セクション
 */
const EventStoresSection = ({ stores }: { stores: string[] }) => {
  if (!stores || stores.length === 0) return null

  return (
    <div className='flex items-start gap-3'>
      <Store className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
      <div className='min-w-0 flex-1'>
        <p className='text-xs font-medium text-muted-foreground'>対象店舗</p>
        <div className='text-sm text-foreground flex flex-wrap gap-x-1'>
          {stores.map((storeKey, index) => {
            const storeName = STORE_NAME_LABELS[storeKey as StoreKey] || storeKey
            return (
              <span key={storeKey} className='flex items-center gap-1'>
                <Link to='/characters/$id' params={{ id: storeKey }} className='text-link-foreground hover:underline'>
                  {storeName}
                </Link>
                {index < stores.length - 1 && <span>、</span>}
              </span>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/**
 * 対象ビッカメ娘セクション。開催店舗から推定せず、明示された対象を表示する。
 */
const EventCharacterSection = ({ event }: { event: Event }) => {
  const characters = resolveEventCharacters(event)

  return (
    <div className='flex items-start gap-3'>
      <UserRound className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
      <div className='min-w-0 flex-1'>
        <p className='text-xs font-medium text-muted-foreground'>対象ビッカメ娘</p>
        <div className='text-sm text-foreground flex flex-wrap gap-x-2'>
          {characters.length === 0 && <span className='text-muted-foreground'>未判定</span>}
          {characters.map((character) =>
            isSpecialCharacter(character) ? (
              <span key={character}>{SPECIAL_CHARACTER_LABELS[character]}</span>
            ) : (
              <Link
                key={character}
                to='/characters/$id'
                params={{ id: character }}
                className='text-link-foreground hover:underline'
              >
                {CHARACTER_NAME_LABELS[character]}
              </Link>
            )
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * 限定数セクション
 */
const EventLimitedQuantitySection = ({ event }: { event: Event }) => {
  if (!event.limitedQuantity || event.conditions.some((c) => c.type === 'everyone')) return null

  return (
    <div className='flex items-start gap-3'>
      <Package className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
      <div className='min-w-0 flex-1'>
        <p className='text-xs font-medium text-muted-foreground'>限定数</p>
        <p className='text-sm text-foreground'>{event.limitedQuantity.toLocaleString()}個</p>
      </div>
    </div>
  )
}

/**
 * 配布条件セクション
 */
const EventConditionsSection = ({ conditions }: { conditions: Event['conditions'] }) => (
  <div className='flex items-start gap-3'>
    <Gift className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
    <div className='min-w-0 flex-1'>
      <p className='text-xs font-medium text-muted-foreground'>配布条件</p>
      <ul className='list-disc list-inside space-y-1 marker:text-muted-foreground'>
        {conditions.map((condition) => (
          <li key={condition.uuid} className='text-sm text-foreground'>
            {getConditionDetail(condition)}
          </li>
        ))}
      </ul>
    </div>
  </div>
)

/**
 * 参考URLセクション
 */
const EventReferenceUrlsSection = ({ referenceUrls }: { referenceUrls?: EventDetail['referenceUrls'] }) => {
  if (!referenceUrls || referenceUrls.length === 0) return null

  return (
    <div className='flex items-start gap-3'>
      <Link2 className='h-5 w-5 text-muted-foreground shrink-0 mt-0.5' />
      <div className='min-w-0 flex-1'>
        <p className='text-xs font-medium text-muted-foreground'>参考URL</p>
        <div className='space-y-1'>
          {referenceUrls.map((ref) => (
            <div key={ref.url}>
              <a
                href={ref.url}
                target='_blank'
                rel='noopener noreferrer'
                className='text-sm text-link-foreground hover:underline'
              >
                {REFERENCE_URL_TYPE_LABELS_LONG[ref.type]}
              </a>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * イベント情報セクションのコンポーネント
 */
export const EventDetailInfo = ({ event }: EventDetailInfoProps) => (
  <motion.div
    key={`info-${event.uuid}`}
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    transition={{ duration: DURATION.normal, delay: 0.3 }}
    className='space-y-3'
  >
    <h2 className='text-xl font-bold text-foreground'>イベント情報</h2>
    <div className='space-y-3'>
      <EventPeriodSection event={event} />
      <EventStoresSection stores={event.stores} />
      <EventCharacterSection event={event} />
      <EventLimitedQuantitySection event={event} />
      <EventConditionsSection conditions={event.conditions} />
      <EventReferenceUrlsSection referenceUrls={event.referenceUrls} />
    </div>
  </motion.div>
)
