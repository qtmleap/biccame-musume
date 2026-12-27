import type { Event, EventStatus } from '@biccame/shared/schemas/event.dto'
import { Link } from '@tanstack/react-router'
import dayjs, { type Dayjs } from 'dayjs'
import type { EventBar } from '@/components/events/gantt/use-gantt-layout'
import { GanttGridCell } from '@/components/events/gantt-chart-parts'
import { getCategoryColor } from '@/components/events/gantt-chart-utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import appContent, { EVENT_CATEGORY_LABELS, EVENT_LABELS, EVENT_STATUS_LABELS } from '@/locales/app.content'

/**
 * ダークの帯は 900 番台の塗りで背景に沈むため、明るい同系色の縁を内側に付けて見分けられるようにする
 */
const DARK_BAR_EDGE: Record<Event['category'], string> = {
  limited_card: 'dark:ring-category-limited-card-solid',
  regular_card: 'dark:ring-category-regular-card-solid',
  ackey: 'dark:ring-category-ackey-solid',
  acsta: 'dark:ring-category-acsta-solid',
  other: 'dark:ring-category-other-solid'
}

const getDarkBarEdge = (category: Event['category'], status: EventStatus): string =>
  status === 'ended' ? 'dark:ring-zinc-500' : DARK_BAR_EDGE[category]

type GanttRowProps = {
  bar: EventBar
  dates: Dayjs[]
  today: Dayjs
  actualMonthEnd: Dayjs
  isScrolling: boolean
  labelOffset: number
  hasDraggedRef: React.MutableRefObject<boolean>
}

export const GanttRow = ({
  bar,
  dates,
  today,
  actualMonthEnd,
  isScrolling,
  labelOffset,
  hasDraggedRef
}: GanttRowProps) => {
  const { event, startOffset, duration, status } = bar

  return (
    <div className='relative flex h-12'>
      {dates.map((date) => (
        <GanttGridCell key={date.format('YYYY-MM-DD')} date={date} today={today} actualMonthEnd={actualMonthEnd} />
      ))}

      {duration > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                'absolute top-1 bottom-1 rounded-sm overflow-hidden dark:ring-1 dark:ring-inset',
                getCategoryColor(event.category, status),
                getDarkBarEdge(event.category, status)
              )}
              style={{
                left: `${startOffset * 32}px`,
                width: `${duration * 32 - 4}px`
              }}
            >
              <div
                className={`absolute inset-y-0 flex flex-col justify-center px-2 transition-opacity duration-150 ${isScrolling ? 'opacity-0' : 'opacity-100'}`}
                style={{ transform: `translateX(${labelOffset}px)` }}
              >
                <span className='text-sm font-medium whitespace-nowrap'>{event.title}</span>
                <span className='flex items-center gap-1.5 text-[13px] whitespace-nowrap'>
                  <span>
                    {EVENT_CATEGORY_LABELS[event.category]}
                    {status !== 'ongoing' && `・${EVENT_STATUS_LABELS[status]}`}
                  </span>
                  {event.stores?.[0] && (
                    <span>({appContent.content.store_name[event.stores[0]] || event.stores[0]})</span>
                  )}
                  <span>
                    {dayjs(event.startDate).format('M/D')}
                    {event.endDate ? `〜${dayjs(event.endDate).format('M/D')}` : EVENT_LABELS.untilStockLasts}
                  </span>
                </span>
              </div>

              <Link
                to='/events/$uuid'
                params={{ uuid: event.uuid }}
                className={cn(
                  // ホバーは枠ではなくバー全体に文字色を薄く重ねる。キーボードのフォーカスだけ文字色のリングを内側に出す
                  'absolute inset-0 rounded-sm transition-colors duration-150 hover:bg-[var(--gantt-foreground)]/10',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--gantt-foreground)]'
                )}
                onClick={(e) => {
                  if (hasDraggedRef.current) {
                    e.preventDefault()
                  }
                }}
                draggable={false}
              >
                <span className='sr-only'>{event.title}の詳細を見る</span>
              </Link>
            </div>
          </TooltipTrigger>
          <TooltipContent side='top' className='max-w-xs'>
            <p className='font-medium'>{event.title}</p>
            <p>
              {EVENT_CATEGORY_LABELS[event.category]}
              {status !== 'ongoing' && `・${EVENT_STATUS_LABELS[status]}`}
            </p>
            {event.stores && event.stores.length > 0 && (
              <p className='text-xs text-muted-foreground'>
                {event.stores.map((key) => appContent.content.store_name[key] || key).join(', ')}
              </p>
            )}
            <p className='text-xs text-muted-foreground'>
              {dayjs(event.startDate).format('M/D')}
              {event.endDate ? `〜${dayjs(event.endDate).format('M/D')}` : EVENT_LABELS.untilStockLasts}
            </p>
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
