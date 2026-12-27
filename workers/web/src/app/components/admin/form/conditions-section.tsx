import type { EventConditionType } from '@biccame/shared/schemas/event.dto'
import { Coins, Dice5, Gift, type LucideIcon, Megaphone, Users, Wallet, X } from 'lucide-react'
import type { UseFieldArrayAppend, UseFieldArrayRemove, UseFormRegister } from 'react-hook-form'
import { v4 as uuidv4 } from 'uuid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { EventFormValues } from '@/lib/event-form'
import { cn } from '@/lib/utils'

type ConditionField = EventFormValues['conditions'][number] & { id: string }

type Props = {
  fields: ConditionField[]
  register: UseFormRegister<EventFormValues>
  remove: UseFieldArrayRemove
  append: UseFieldArrayAppend<EventFormValues, 'conditions'>
  error?: string
}

const CONDITION_TOGGLES: readonly { type: EventConditionType; label: string; Icon: LucideIcon }[] = [
  { type: 'purchase', label: '購入金額', Icon: Coins },
  { type: 'charge', label: '入金金額', Icon: Wallet },
  { type: 'first_come', label: '先着', Icon: Users },
  { type: 'lottery', label: '抽選', Icon: Dice5 },
  { type: 'everyone', label: '全員配布', Icon: Megaphone }
]

/** 先着・抽選・全員配布は、どれか 1 つしか選べない。 */
const isDistributionType = (type: EventConditionType) =>
  type === 'first_come' || type === 'lottery' || type === 'everyone'

const setValueAs = (v: unknown) => (v === '' || v === null || v === undefined ? undefined : Number(v))

export const ConditionsSection = ({ fields, register, remove, append, error }: Props) => {
  const hasConditionType = (type: EventConditionType) => fields.some((field) => field.type === type)
  const hasDistributionCondition = () => fields.some((field) => isDistributionType(field.type))

  const handleAdd = (type: EventConditionType) => {
    if (hasConditionType(type)) {
      const index = fields.findIndex((field) => field.type === type)
      if (index !== -1) remove(index)
      return
    }
    const uuid = uuidv4()
    const condition =
      type === 'purchase'
        ? { uuid, type, purchaseAmount: 3000 }
        : type === 'charge'
          ? { uuid, type, chargeAmount: 1000 }
          : type === 'everyone'
            ? { uuid, type }
            : { uuid, type, quantity: 100 }
    append(condition)
  }

  return (
    <div>
      <div className='mb-1.5 flex items-center gap-1.5 text-sm font-medium'>
        <Gift className='size-4' />
        配布条件
      </div>
      <div className='mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3'>
        {CONDITION_TOGGLES.map(({ type, label, Icon }) => {
          const selected = hasConditionType(type)
          return (
            // 選択中は塗り、未選択は枠線。赤は削除・エラーと紛らわしいため、選択状態には使わない。
            <Button
              key={type}
              type='button'
              size='sm'
              variant={selected ? 'default' : 'outline'}
              aria-pressed={selected}
              onClick={() => handleAdd(type)}
              disabled={isDistributionType(type) && hasDistributionCondition() && !selected}
              className={cn(!selected && 'border-card-border')}
            >
              <Icon className='mr-1.5 size-4' />
              {label}
            </Button>
          )
        })}
      </div>
      {error && <p className='mb-2 text-xs text-destructive'>{error}</p>}
      <div className='grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-x-4 sm:divide-x sm:divide-card-border'>
        {fields.map((field, index) => (
          <div key={field.id} className={index % 2 === 0 ? 'sm:pr-4' : 'sm:pl-4'}>
            <div className='flex items-center gap-2'>
              <div className='flex-1'>
                {(field.type === 'purchase' || field.type === 'charge') && (
                  <div className='flex items-center gap-2'>
                    <Coins className='size-4 shrink-0 text-muted-foreground' />
                    <Input
                      type='number'
                      min='0'
                      step='1'
                      aria-label={field.type === 'charge' ? '入金金額' : '購入金額'}
                      {...register(
                        field.type === 'charge'
                          ? `conditions.${index}.chargeAmount`
                          : `conditions.${index}.purchaseAmount`,
                        { setValueAs }
                      )}
                      className='w-full'
                    />
                    <span className='shrink-0 text-sm text-muted-foreground'>
                      {field.type === 'charge' ? '円以上入金' : '円以上購入'}
                    </span>
                  </div>
                )}
                {field.type === 'first_come' && (
                  <div className='flex items-center gap-2'>
                    <Users className='size-4 shrink-0 text-muted-foreground' />
                    <Input
                      type='number'
                      min='1'
                      {...register(`conditions.${index}.quantity`, { setValueAs })}
                      className='w-full'
                    />
                    <span className='shrink-0 text-sm text-muted-foreground'>名</span>
                  </div>
                )}
                {field.type === 'lottery' && (
                  <div className='flex items-center gap-2'>
                    <Dice5 className='size-4 shrink-0 text-muted-foreground' />
                    <Input
                      type='number'
                      min='1'
                      {...register(`conditions.${index}.quantity`, { setValueAs })}
                      className='w-full'
                    />
                    <span className='shrink-0 text-sm text-muted-foreground'>名</span>
                  </div>
                )}
                {field.type === 'everyone' && (
                  <div className='flex items-center gap-2'>
                    <Megaphone className='size-4 shrink-0 text-muted-foreground' />
                    <span className='text-sm text-muted-foreground'>全員配布</span>
                  </div>
                )}
              </div>
              <Button type='button' size='icon' variant='ghost' onClick={() => remove(index)}>
                <X className='size-4' />
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
