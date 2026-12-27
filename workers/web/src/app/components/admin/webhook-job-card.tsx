import { filterWebhookPost, type WebhookKeywordVerdict } from '@biccame/shared/event-detect/detection'
import type { KeywordHit } from '@biccame/shared/event-detect/filter'
import type { StoreData } from '@biccame/shared/schemas/store.dto'
import type { WebhookCandidate, WebhookJob } from '@biccame/shared/schemas/webhook.dto'
import { Link } from '@tanstack/react-router'
import dayjs from 'dayjs'
import {
  ArrowUpRight,
  ChevronRight,
  CircleMinus,
  CirclePlay,
  Flag,
  type LucideIcon,
  Megaphone,
  Repeat2
} from 'lucide-react'
import { GOLD_TONE, TONE } from '@/components/admin/event-detect/constants'
import { webhookDiscoveryActionLabel } from '@/components/admin/webhook-discovery-labels'
import {
  detectionScoreLabel,
  webhookAccountLabel,
  webhookCandidateTitle,
  webhookKeywordVerdictLabel,
  webhookPostStatusLabel
} from '@/components/admin/webhook-labels'
import { WebhookStatusBadge } from '@/components/admin/webhook-status-badge'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

// 進行中・失敗ジョブだけヘッダーにコンパクトな状態バッジを添える（保留・対象外はカード全体の表現とフッターで十分）。
const showsOperationalBadge = (status: WebhookJob['status']): boolean =>
  status === 'failed' || status === 'queued' || status === 'processing'

const POST_STATUS_ICONS: Readonly<Record<NonNullable<WebhookJob['postStatus']>, LucideIcon>> = {
  announce: Megaphone,
  start: CirclePlay,
  ongoing: Repeat2,
  end: Flag
}

const KEYWORD_TONES: Readonly<Record<WebhookKeywordVerdict, string>> = {
  match: TONE.success,
  mismatch: TONE.muted,
  excluded: TONE.destructive
}

/** 未連携候補のうち、要確認・対象外だけ控えめなラベルを添える。連携済みはカード枠・フッター帯と太字リンクで示す。 */
const UnlinkedCandidateBadge = ({ candidate }: { candidate: Pick<WebhookCandidate, 'status' | 'discovery'> }) => {
  if (candidate.status === 'ignored' || candidate.discovery?.relevance === 'not_detected') {
    return (
      <Badge variant='outline' className={cn('px-1.5 py-0 text-[10px] whitespace-nowrap', TONE.muted)}>
        対象外
      </Badge>
    )
  }
  if (candidate.discovery?.relevance === 'uncertain') {
    return (
      <Badge variant='outline' className={cn('px-1.5 py-0 text-[10px] whitespace-nowrap', TONE.warning)}>
        要確認
      </Badge>
    )
  }
  return null
}

/** 投稿ステータス（告知・開始・継続・終了・却下・未判定）のアイコンと配色。未確定は破線枠＋薄い文字色で区別する。 */
const postStatusVisual = (
  job: Pick<WebhookJob, 'status' | 'postStatus'>,
  tentative: boolean
): { Icon: LucideIcon | undefined; className: string } => {
  if (job.status === 'ignored') {
    return {
      Icon: CircleMinus,
      className: 'border-transparent bg-muted text-status-ended-foreground'
    }
  }
  if (job.postStatus === null) {
    return { Icon: undefined, className: 'border-card-border' }
  }
  const Icon = POST_STATUS_ICONS[job.postStatus]
  if (tentative) {
    return {
      Icon,
      className: 'border-dashed border-card-border bg-transparent text-muted-foreground'
    }
  }
  return { Icon, className: GOLD_TONE[job.postStatus] }
}

type CandidateSummary = {
  key: string
  title: string
  eventId: string | null
  count: number
  representative: WebhookCandidate
}

/** 一覧表示では同名のイベント候補（店舗違いの同名イベント等）を 1 行にまとめる。 */
const summarizeCandidates = (candidates: readonly WebhookCandidate[]): CandidateSummary[] => {
  const groups = new Map<string, CandidateSummary>()
  for (const candidate of candidates) {
    const title = webhookCandidateTitle(candidate)
    const key = `${candidate.eventId !== null ? 'linked' : 'unlinked'}:${title}`
    const existing = groups.get(key)
    if (existing === undefined) {
      groups.set(key, { key, title, eventId: candidate.eventId, count: 1, representative: candidate })
    } else {
      groups.set(key, { ...existing, count: existing.count + 1 })
    }
  }
  return [...groups.values()]
}

/** 登録済みイベントがあればリンク、無ければAIの下書き名を「候補」として控えめに表示する。 */
const WebhookEventName = ({ job }: { job: WebhookJob }) => {
  if (job.candidates.length > 0) {
    const summaries = summarizeCandidates(job.candidates)
    return (
      <ul className='space-y-1'>
        {summaries.map((summary) => (
          <li key={summary.key} className='flex flex-wrap items-center gap-1.5'>
            {summary.eventId !== null ? (
              <Link
                to='/events/$uuid'
                params={{ uuid: summary.eventId }}
                className='min-w-0 break-words font-semibold text-foreground hover:underline'
              >
                {summary.title}
              </Link>
            ) : (
              <>
                <span className='min-w-0 break-words text-muted-foreground'>{summary.title}</span>
                <UnlinkedCandidateBadge candidate={summary.representative} />
              </>
            )}
            {summary.count > 1 && (
              <span className='text-[11px] text-muted-foreground tabular-nums'>×{summary.count}</span>
            )}
          </li>
        ))}
      </ul>
    )
  }
  if (job.eventId !== null && job.eventTitle !== null) {
    return (
      <Link
        to='/events/$uuid'
        params={{ uuid: job.eventId }}
        className='block min-w-0 break-words font-semibold text-foreground hover:underline'
      >
        {job.eventTitle}
      </Link>
    )
  }
  const draftTitle = job.draft === null ? undefined : job.draft.title
  if (draftTitle === undefined)
    return job.discovery !== undefined && job.discovery !== null ? (
      <div className='flex flex-wrap items-center gap-1.5 text-muted-foreground'>
        <span>{webhookDiscoveryActionLabel(job.discovery.action)}</span>
        <UnlinkedCandidateBadge candidate={job} />
      </div>
    ) : (
      <span className='text-muted-foreground'>—</span>
    )
  return (
    <div className='flex flex-wrap items-center gap-1.5 text-muted-foreground'>
      <span className='min-w-0 break-words'>{draftTitle}</span>
      <Badge
        variant='outline'
        className='border-warning/50 bg-warning/15 px-1.5 py-0 text-[10px] text-foreground whitespace-nowrap'
        title='AIの下書き。未登録'
      >
        候補
      </Badge>
    </div>
  )
}

const SNIPPET_BEFORE_CHARS = 24
const SNIPPET_START_THRESHOLD = 36

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 一致したキーワードのうち、プレビューの起点に使う位置を返す（景品・配布・条件を優先）。 */
const focusKeywordIndex = (text: string, hits: readonly KeywordHit[]): number => {
  const primary = hits.filter((hit) => hit.group === 'item' || hit.group === 'give' || hit.group === 'condition')
  const candidates = primary.length > 0 ? primary : hits
  const indices = candidates.map((hit) => text.indexOf(hit.keyword)).filter((index) => index >= 0)
  return indices.length === 0 ? -1 : Math.min(...indices)
}

/** 一致語が先頭から離れている長文だけ、一致語の手前から切り出して 3 行内に収める。 */
const buildFocusedPreview = (text: string, hits: readonly KeywordHit[]): string => {
  const index = focusKeywordIndex(text, hits)
  if (index < 0) return text
  const prefix = text.slice(0, index)
  const newlineCount = prefix.split('\n').length - 1
  if (index <= SNIPPET_START_THRESHOLD && newlineCount <= 1) return text
  const lineStart = text.lastIndexOf('\n', index) + 1
  const start = index - lineStart <= SNIPPET_BEFORE_CHARS ? lineStart : Math.max(0, index - SNIPPET_BEFORE_CHARS)
  if (start === 0) return text
  return `…${text.slice(start).trimStart()}`
}

/** 一致したキーワードを太い赤字で強調表示する。エラーや削除の赤と区別するため、リンクと同じ文字色を使う。 */
const HighlightedPostPreview = ({ text, hits }: { text: string; hits: readonly KeywordHit[] }) => {
  const keywords = [...new Set(hits.map((hit) => hit.keyword))]
  if (keywords.length === 0) return <>{text}</>
  const snippet = buildFocusedPreview(text, hits)
  const pattern = new RegExp(
    `(${[...keywords]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|')})`,
    'g'
  )
  const keywordSet = new Set(keywords)
  return (
    <>
      {snippet.split(pattern).map((part, index) =>
        keywordSet.has(part) ? (
          <mark key={`${index}:${part}`} className='bg-transparent font-semibold text-link-foreground'>
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  )
}

/** 既存イベントへ連携済み（複数候補なら全件連携・一部連携を区別）かどうか。 */
const linkStateOf = (job: WebhookJob): 'linked' | 'partial' | 'unlinked' => {
  if (job.candidates.length > 0) {
    const linkedCount = job.candidates.filter((candidate) => candidate.eventId !== null).length
    if (linkedCount === job.candidates.length) return 'linked'
    return linkedCount > 0 ? 'partial' : 'unlinked'
  }
  return job.eventId !== null ? 'linked' : 'unlinked'
}

export type WebhookJobCardProps = {
  job: WebhookJob
  characters: readonly StoreData[]
  tentative: boolean
  tentativeReason: string | undefined
}

/** Webhook 受信履歴の 1 件分のカード。 */
export const WebhookJobCard = ({ job, characters, tentative, tentativeReason }: WebhookJobCardProps) => {
  const accountLabel = webhookAccountLabel(job.post.screenName, characters)
  const postPreview = job.post.text.trim()
  const character = characters.find(
    (entry) => entry.character.twitter_id?.toLowerCase() === job.post.screenName.toLowerCase()
  )
  const filterResult = filterWebhookPost(job.post)
  const verdict: WebhookKeywordVerdict =
    filterResult.reason === undefined ? 'match' : filterResult.reason === 'no_keyword' ? 'mismatch' : 'excluded'
  const matchedHits = verdict === 'match' ? filterResult.hits : []
  const { Icon: PostStatusIcon, className: postStatusClass } = postStatusVisual(job, tentative)
  const linkState = linkStateOf(job)

  return (
    <article
      data-slot='webhook-job-card'
      data-status={job.status}
      data-linked={linkState}
      className={cn(
        'flex h-full flex-col gap-2 rounded-xl border bg-card p-3 shadow-xs',
        linkState === 'linked' && 'border-success/45 dark:border-success/40',
        linkState === 'partial' && 'border-warning/50 dark:border-warning/40',
        linkState === 'unlinked' && 'border-zinc-200 dark:border-card-border'
      )}
    >
      <div className='flex items-start justify-between gap-2'>
        <a
          href={job.sourceUrl}
          target='_blank'
          rel='noopener noreferrer'
          title={accountLabel}
          aria-label={`${accountLabel}の元投稿を開く`}
          data-field='account'
          className='group flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'
        >
          {/* キャラ立ち絵は白背景前提の mix-blend-multiply のため、画像があるときだけ明色の丸土台を敷いてダークモードの沈みを防ぐ。 */}
          <Avatar
            className={cn(
              'size-8 shrink-0 border border-card-border',
              character !== undefined && 'bg-card dark:bg-foreground'
            )}
            aria-hidden='true'
          >
            {character !== undefined && (
              <AvatarImage
                src={character.character.image_url}
                alt=''
                className='mix-blend-multiply scale-150 translate-y-[20%]'
              />
            )}
            <AvatarFallback className='bg-muted text-xs text-muted-foreground'>
              {(character === undefined ? job.post.screenName : accountLabel).slice(0, 1)}
            </AvatarFallback>
          </Avatar>
          <span className='min-w-0'>
            <span className='flex items-center gap-0.5'>
              <span className='truncate text-sm font-semibold leading-tight text-foreground group-hover:underline'>
                {accountLabel}
              </span>
              <ArrowUpRight
                className='size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100'
                aria-hidden='true'
              />
            </span>
            <span className='flex flex-wrap items-center gap-x-1.5 text-[11px] leading-tight text-muted-foreground'>
              <time dateTime={job.post.createdAt} data-field='created-at' className='tabular-nums'>
                {dayjs(job.post.createdAt).format('YYYY/MM/DD HH:mm:ss')}
              </time>
              <Badge
                variant='outline'
                data-field='keyword'
                title='現在のキーワードルールによる判定'
                className={cn('px-1.5 py-0 text-[10px] whitespace-nowrap', KEYWORD_TONES[verdict])}
              >
                {webhookKeywordVerdictLabel(verdict)}
              </Badge>
              {job.post.kind === 'retweet' && (
                <span className='inline-flex items-center gap-0.5'>
                  <Repeat2 className='size-3' aria-hidden='true' />
                  RT
                </span>
              )}
            </span>
          </span>
        </a>
        <div className='flex shrink-0 items-center gap-1.5'>
          {showsOperationalBadge(job.status) && <WebhookStatusBadge status={job.status} compact />}
          <Badge
            variant='outline'
            data-field='post-status'
            title={tentative ? tentativeReason : undefined}
            className={cn('px-1.5 py-0.5 text-[11px] whitespace-nowrap', postStatusClass)}
          >
            {PostStatusIcon !== undefined && <PostStatusIcon className='size-3' aria-hidden='true' />}
            {webhookPostStatusLabel(job)}
          </Badge>
          <Badge
            variant='outline'
            data-field='confidence'
            className={cn(
              'border-card-border px-1.5 py-0.5 text-[11px] whitespace-nowrap',
              job.confidence === null ? 'text-muted-foreground' : 'bg-muted/40 text-foreground'
            )}
          >
            {job.confidence === null ? (
              '—'
            ) : (
              <span className='font-mono tabular-nums'>{detectionScoreLabel(job.confidence)}</span>
            )}
          </Badge>
        </div>
      </div>

      <p
        data-field='post-text'
        className={cn(
          'line-clamp-3 whitespace-pre-line break-words text-xs leading-snug',
          postPreview.length === 0 || job.status === 'ignored' ? 'text-muted-foreground' : 'text-foreground'
        )}
        title={postPreview.length === 0 ? undefined : postPreview}
      >
        {postPreview.length === 0 ? '—' : <HighlightedPostPreview text={postPreview} hits={matchedHits} />}
      </p>

      <div
        className={cn(
          '-mx-3 -mb-3 mt-auto flex items-center justify-between gap-2 rounded-b-xl border-t border-separator px-3 py-2',
          linkState === 'linked' && 'bg-success/10',
          linkState === 'partial' && 'bg-warning/10'
        )}
      >
        <div data-field='event-name' className='min-w-0 flex-1 text-xs'>
          <WebhookEventName job={job} />
        </div>
        <div data-field='detail-link' className='shrink-0'>
          <Button asChild variant='ghost' size='sm' className='-mr-1.5 flex h-7 w-fit items-center px-2 text-xs'>
            <Link to='/admin/webhooks/$postId' params={{ postId: job.postId }} aria-label={`${accountLabel}の判定詳細`}>
              詳細
              <ChevronRight className='size-3.5' />
            </Link>
          </Button>
        </div>
      </div>
    </article>
  )
}
