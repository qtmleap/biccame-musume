import { type CalendarEvent, filterMonthEvents } from '@biccame/shared/domain/calendar'
import { createFileRoute } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { X } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'
import { CalendarHeader, CalendarMonthDots, CalendarMonthTabs } from '@/components/calendar/calendar-controls'
import { CalendarEventDrawerContent } from '@/components/calendar/calendar-event-drawer-content'
import { CalendarEventList } from '@/components/calendar/calendar-event-list'
import { CalendarGrid } from '@/components/calendar/calendar-grid'
import { LoadingFallback } from '@/components/common/loading-fallback'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerClose, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { useCharacters } from '@/hooks/use-characters'
import { useMediaQuery } from '@/hooks/use-media-query'

/**
 * カレンダーコンテンツ
 */
const CalendarContent = () => {
  const { data: allCharacters } = useCharacters()
  const today = dayjs()
  const [selectedYear, setSelectedYear] = useState(today.year())
  const [selectedMonth, setSelectedMonth] = useState(today.month() + 1)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const isMobile = useMediaQuery('(max-width: 768px)')

  const events = useMemo(() => {
    return filterMonthEvents(allCharacters, selectedMonth, selectedYear)
  }, [allCharacters, selectedMonth, selectedYear])

  const handleDayClick = (day: number, dayEvents: CalendarEvent[]) => {
    if (dayEvents.length > 0) {
      setSelectedDay(day)
      setDrawerOpen(true)
    }
  }

  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedYear((prev) => prev - 1)
      setSelectedMonth(12)
    } else {
      setSelectedMonth((prev) => prev - 1)
    }
  }

  const handleNextMonth = () => {
    if (selectedMonth === 12) {
      setSelectedYear((prev) => prev + 1)
      setSelectedMonth(1)
    } else {
      setSelectedMonth((prev) => prev + 1)
    }
  }

  const handleCurrentMonth = () => {
    const currentTime = dayjs()
    setSelectedYear(currentTime.year())
    setSelectedMonth(currentTime.month() + 1)
  }

  const selectedDayEvents = selectedDay ? events.filter((event) => dayjs(event.date).date() === selectedDay) : []

  return (
    <div className='mx-auto px-4 py-2 md:py-4 md:px-8 max-w-6xl'>
      <CalendarHeader
        year={selectedYear}
        month={selectedMonth}
        onPrevMonth={handlePrevMonth}
        onNextMonth={handleNextMonth}
        onCurrentMonth={handleCurrentMonth}
      />

      {/* 先頭の月が画面端で切れて見えないよう、モバイルの月選択は内側に余白を取る */}
      <div className='px-2 md:hidden'>
        <CalendarMonthDots selectedMonth={selectedMonth} onSelectMonth={setSelectedMonth} />
      </div>
      <CalendarMonthTabs selectedMonth={selectedMonth} onSelectMonth={setSelectedMonth} />

      {isMobile ? (
        <CalendarEventList year={selectedYear} month={selectedMonth} events={events} onDayClick={handleDayClick} />
      ) : (
        <CalendarGrid year={selectedYear} month={selectedMonth} events={events} onDayClick={handleDayClick} />
      )}

      <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} direction='right'>
        <DrawerContent className='w-80 sm:max-w-80!'>
          <DrawerHeader className='relative pr-14'>
            <DrawerTitle>
              {selectedYear}年{selectedMonth}月{selectedDay}日
            </DrawerTitle>
            <DrawerClose asChild>
              <Button variant='ghost' size='icon' aria-label='閉じる' className='absolute top-2 right-2'>
                <X className='size-4' />
              </Button>
            </DrawerClose>
          </DrawerHeader>
          <CalendarEventDrawerContent
            year={selectedYear}
            month={selectedMonth}
            day={selectedDay || 0}
            events={selectedDayEvents}
          />
        </DrawerContent>
      </Drawer>

      <div className='flex flex-wrap justify-center gap-4 text-sm text-muted-foreground'>
        <div className='flex items-center gap-2'>
          <div className='w-4 h-4 rounded-md bg-action-interest/15 border-card' />
          <span>爆誕記念日</span>
        </div>
        <div className='flex items-center gap-2'>
          <div className='w-4 h-4 rounded-md bg-info/15 border-card' />
          <span>店舗記念日</span>
        </div>
        <div className='flex items-center gap-2'>
          {/* カレンダーの祝日は塗りではなく日付の文字色で示すため、凡例も同じ表現にする */}
          <span
            aria-hidden='true'
            className='flex size-4 items-center justify-center font-numeric text-base font-black leading-none text-calendar-sunday'
          >
            1
          </span>
          <span>祝日</span>
        </div>
      </div>
    </div>
  )
}

/**
 * ルートコンポーネント
 */
const RouteComponent = () => (
  <Suspense fallback={<LoadingFallback />}>
    <CalendarContent />
  </Suspense>
)

export const Route = createFileRoute('/calendar/')({
  component: RouteComponent
})
