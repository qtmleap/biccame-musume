import { getDisplayName } from '@biccame/shared/domain/character'
import { getStorePosition } from '@biccame/shared/domain/store-position'
import type { StoreData } from '@biccame/shared/schemas/store.dto'
import { MapPin } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'

type StoreListItemProps = {
  character: StoreData
  distance?: number
}

/**
 * 店舗一覧用のコンパクトな表示コンポーネント
 */
export const StoreListItem = ({ character, distance }: StoreListItemProps) => {
  const position = getStorePosition(character)
  const imageUrl = character.character?.image_url

  return (
    <div className='flex items-center gap-3 p-2'>
      {/* アバター画像 */}
      <Avatar className='bg-card dark:bg-foreground w-12 h-12'>
        <AvatarImage src={imageUrl} alt={character.character?.name || ''} className='object-cover mix-blend-multiply' />
        <AvatarFallback className='bg-muted'>
          <MapPin className='w-4 h-4 text-muted-foreground' />
        </AvatarFallback>
      </Avatar>

      {/* 店舗情報 */}
      <div className='flex-1 min-w-0'>
        <h3 className='font-semibold text-sm text-foreground truncate'>
          {getDisplayName(character.character?.name || '')}
        </h3>
        {!position && <p className='text-xs text-muted-foreground mt-0.5'>地図位置未登録</p>}
        {position && distance !== undefined && (
          <div className='flex items-center gap-1 mt-0.5'>
            <MapPin className='w-3 h-3 text-muted-foreground' />
            <span className='text-xs text-muted-foreground'>
              {distance < 1 ? `${Math.round(distance * 1000)}m` : `${distance.toFixed(1)}km`}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
