import type { RouteResult } from '@/components/route/types'
import { ROUTE_LABELS } from '@/locales/app.content'

type Props = {
  result: RouteResult
}

/**
 * ルート計算結果の表示
 */
export const RouteResultCard = ({ result }: Props) => {
  return (
    <div className='space-y-4'>
      <h2 className='text-lg font-bold'>ルート案内</h2>

      <div className='grid grid-cols-2 gap-4'>
        <div className='bg-primary/10 text-primary rounded-lg p-4 text-center'>
          <div className='text-sm'>店舗間の直線距離</div>
          <div className='text-xl font-bold tabular-nums'>{result.totalDistance.toFixed(1)} km</div>
        </div>
        <div className='bg-primary/10 text-primary rounded-lg p-4 text-center'>
          <div className='text-sm'>総所要時間</div>
          <div className='text-xl font-bold tabular-nums'>
            {result.status === 'estimated' ? result.totalDuration : '所要時間を取得できませんでした'}
          </div>
        </div>
      </div>

      {result.status === 'estimated' && <p className='text-sm'>AIによる参考経路</p>}
      <p className='text-sm text-muted-foreground'>交通機関での最短経路を保証するものではありません。</p>
      <div className='space-y-2'>
        <div className='font-medium'>直線距離を基準にした訪問順</div>
        <div>
          {result.route.map((store, index) => {
            const leg = result.status === 'estimated' ? result.legs[index] : undefined

            return (
              <div key={store.id}>
                {/* 店舗名 */}
                <div className='flex items-center gap-2 py-2 text-sm'>
                  <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-success text-xs text-success-foreground'>
                    {index + 1}
                  </span>
                  <span className='font-medium'>{store.name}</span>
                </div>

                {result.route[index + 1] && (
                  <a
                    className='text-sm underline'
                    target='_blank'
                    rel='noopener noreferrer'
                    href={`https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(store.station)}&destination=${encodeURIComponent(result.route[index + 1].station)}&travelmode=transit`}
                  >
                    外部経路検索で確認
                  </a>
                )}
                {/* 経路情報 */}
                {leg && leg.routes.length > 0 && (
                  <div className='ml-3 flex gap-6'>
                    {/* 縦線 + 合計時間オーバーレイ */}
                    <div className='relative flex flex-col items-center'>
                      <div className='h-full w-1 rounded-full bg-info' />
                      {/* 合計時間を中央にオーバーレイ */}
                      <div className='absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-info px-2 py-0.5 text-sm font-medium tabular-nums text-info-foreground whitespace-nowrap'>
                        {leg.duration}分
                      </div>
                    </div>
                    {/* 経路詳細 */}
                    <div className='text-muted-foreground text-sm'>
                      {leg.routes.map((segment, i) => (
                        <div key={`${segment.operator}-${segment.line}-${segment.from}`}>
                          {/* 出発駅 */}
                          <div className='py-1 font-medium'>
                            {segment.from}
                            {!segment.from.endsWith(ROUTE_LABELS.station) && ROUTE_LABELS.station}
                          </div>
                          {/* 路線情報 */}
                          <div className='text-muted-foreground flex items-center gap-2 py-1 pl-2 text-xs'>
                            <span className='tabular-nums'>{segment.duration}分</span>
                            <span>|</span>
                            <span>
                              {segment.operator} {segment.line}
                            </span>
                          </div>
                          {/* 到着駅（次のセグメントがない場合のみ表示） */}
                          {i === leg.routes.length - 1 && (
                            <div className='py-1 font-medium'>
                              {segment.to}
                              {!segment.to.endsWith(ROUTE_LABELS.station) && ROUTE_LABELS.station}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
