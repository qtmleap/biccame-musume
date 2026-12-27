import type { Dayjs } from 'dayjs'
import { useEffect, useRef } from 'react'
import { GanttRow } from '@/components/events/gantt/gantt-row'
import type { EventBar } from '@/components/events/gantt/use-gantt-layout'
import { GanttDateHeader } from '@/components/events/gantt-chart-parts'
import { hideScrollbarStyle } from '@/components/events/gantt-chart-utils'
import { GANTT_CHART_LABELS } from '@/locales/app.content'

/**
 * 日付ヘッダーと本体の横スクロールを双方向に揃える。
 * 揃えた側にも遅れて scroll イベントが届くため、自分で動かした位置と一致する通知は読み飛ばす
 * （書き戻すと、慣性スクロールで先に進んだ側が引き戻される）。
 */
const linkHorizontalScroll = (header: HTMLElement, body: HTMLElement) => {
  const echoes = new Map<HTMLElement, number>()

  const follow = (source: HTMLElement, target: HTMLElement) => {
    const echo = echoes.get(source)
    echoes.delete(source)
    if (echo === source.scrollLeft) return

    const previous = target.scrollLeft
    target.scrollLeft = source.scrollLeft
    if (target.scrollLeft !== previous) echoes.set(target, target.scrollLeft)
  }

  const followHeader = () => follow(header, body)
  const followBody = () => follow(body, header)

  followBody()
  header.addEventListener('scroll', followHeader, { passive: true })
  body.addEventListener('scroll', followBody, { passive: true })
  return () => {
    header.removeEventListener('scroll', followHeader)
    body.removeEventListener('scroll', followBody)
  }
}

type GanttTimelineProps = {
  eventBars: EventBar[]
  dates: Dayjs[]
  today: Dayjs
  actualMonthEnd: Dayjs
  monthOffset: number
  isScrolling: boolean
  isDragging: boolean
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  onScroll: () => void
  onMouseDown: (e: React.MouseEvent) => void
  onMouseMove: (e: React.MouseEvent) => void
  onMouseUp: () => void
  onMouseLeave: () => void
  getLabelOffset: (startOffset: number, duration: number) => number
  hasDraggedRef: React.MutableRefObject<boolean>
}

export const GanttTimeline = ({
  eventBars,
  dates,
  today,
  actualMonthEnd,
  monthOffset,
  isScrolling,
  isDragging,
  scrollContainerRef,
  onScroll,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onMouseLeave,
  getLabelOffset,
  hasDraggedRef
}: GanttTimelineProps) => {
  const headerScrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const body = scrollContainerRef.current
    const header = headerScrollRef.current
    if (!body || !header) return
    return linkHorizontalScroll(header, body)
  }, [scrollContainerRef])

  return (
    <>
      <style>{hideScrollbarStyle}</style>
      <div className='relative'>
        <div
          ref={headerScrollRef}
          aria-hidden='true'
          className='gantt-scroll-container sticky top-12 md:top-14 z-10 overflow-x-auto bg-page-bg'
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          <div className='min-w-max'>
            <GanttDateHeader dates={dates} today={today} actualMonthEnd={actualMonthEnd} />
          </div>
        </div>
        <section
          ref={scrollContainerRef}
          aria-label={GANTT_CHART_LABELS.ariaLabel}
          aria-describedby='gantt-scroll-hint'
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the named timetable region.
          tabIndex={0}
          className={`gantt-scroll-container @container overflow-x-auto ${isDragging ? 'cursor-grabbing select-none' : 'cursor-grab'}`}
          style={{
            scrollbarWidth: 'none',
            msOverflowStyle: 'none',
            touchAction: 'pan-x pan-y'
          }}
          onScroll={onScroll}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={onMouseUp}
          onMouseLeave={onMouseLeave}
        >
          <div className='min-w-max'>
            <div key={`gantt-${monthOffset}-${eventBars.map((b) => b.event.uuid).join('-')}`}>
              {eventBars.map((bar) => (
                <GanttRow
                  key={bar.event.uuid}
                  bar={bar}
                  dates={dates}
                  today={today}
                  actualMonthEnd={actualMonthEnd}
                  isScrolling={isScrolling}
                  labelOffset={getLabelOffset(bar.startOffset, bar.duration)}
                  hasDraggedRef={hasDraggedRef}
                />
              ))}
            </div>

            {eventBars.length === 0 && (
              // 行が無くてもヘッダーと同じ幅を保ち、横スクロールの位置がずれないようにする
              <div style={{ width: `${dates.length * 32}px` }}>
                <div className='sticky left-0 w-[100cqw] py-8 text-center text-muted-foreground'>
                  表示するイベントがありません
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </>
  )
}
