import { GanttMonthSelector } from '@/components/events/gantt-chart-parts'
import { Button } from '@/components/ui/button'

type GanttHeaderProps = {
  monthOffset: number
  onMonthSelect: (offset: number) => void
  onToday: () => void
}

export const GanttHeader = ({ monthOffset, onMonthSelect, onToday }: GanttHeaderProps) => (
  <>
    <GanttMonthSelector monthOffset={monthOffset} onSelect={onMonthSelect} />
    {/* 日程表の aria-describedby が参照する。画面には出さない */}
    <p id='gantt-scroll-hint' className='sr-only'>
      左右にスクロールして日付を確認できます
    </p>
    <div className='flex justify-end mb-2'>
      <Button size='sm' variant='outline' onClick={onToday}>
        今日の位置へ
      </Button>
    </div>
  </>
)
