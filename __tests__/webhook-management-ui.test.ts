import { describe, expect, test } from 'bun:test'
import { webhookAccountLabel, webhookKeywordLabel } from '@/components/admin/webhook-labels'
import { cardField, characters, jobCardsOf, listJob, renderList, statusCell } from './fixtures/webhook-management'

describe('Webhook管理画面の判定・通知表示', () => {
  test('受信履歴はカード一覧でアカウント・投稿内容・判定・ステータス・精度・イベント名・詳細を表示し、モデルは出さない', async () => {
    const markup = await renderList([listJob])
    expect(markup).not.toContain('<table')
    expect(jobCardsOf(markup)).toHaveLength(1)
    expect(markup).toContain('@synthetic_account')
    expect(markup).toContain('2026/10/02')
    const dateElement = cardField(markup, 'created-at')
    expect(dateElement).toContain('tabular-nums')
    expect(markup).not.toContain('2026/10/05')
    expect(statusCell(markup)).toContain('>継続</span>')
    expect(markup).not.toContain('99%')
    expect(cardField(markup, 'confidence')).toContain('72.0%')
    expect(markup.indexOf('data-field="post-status"')).toBeLessThan(markup.indexOf('data-field="confidence"'))
    expect(cardField(markup, 'model')).toBeUndefined()
    expect(markup).not.toContain('clef-flash')
    expect([...markup.matchAll(/\d+\.\d%/g)]).toHaveLength(1)
    expect(markup).toContain(`href="/events/${listJob.eventId}"`)
    expect(markup).toContain('紐付け先の実イベント名')
    expect(markup).not.toContain(`/events/${listJob.eventUUID}`)
    expect(cardField(markup, 'post-text')).toContain('一覧に表示する投稿本文')
    for (const hidden of ['処理回数', 'Discord通知', '保留', '送信結果不明']) {
      expect(markup).not.toContain(hidden)
    }
    expect(markup).toContain('border-separator')
    expect(markup).toContain('title="現在のキーワードルールによる判定"')
  })

  test.each(['長い投稿本文'.repeat(100), `https://example.invalid/${'a'.repeat(500)}`, '一行目\n二行目\n三行目'])(
    '投稿プレビューは長文・URL・改行を3行に収め、全文を説明に残す: %s',
    async (text) => {
      const markup = await renderList([{ ...listJob, post: { ...listJob.post, text } }])
      const preview = cardField(markup, 'post-text')
      expect(preview).toContain('line-clamp-3 whitespace-pre-line break-words')
      expect(preview).toContain(`title="${text}"`)
      expect(preview).toContain(text)
      expect(preview).not.toContain('whitespace-nowrap')
    }
  )

  test.each(['', ' \n\t '])('投稿本文が空ならプレビューにダッシュを出す: %s', async (text) => {
    const markup = await renderList([{ ...listJob, post: { ...listJob.post, text } }])
    const preview = cardField(markup, 'post-text')
    expect(preview).toContain('>—</p>')
    expect(preview).not.toContain('title=')
  })

  test('投稿本文のHTMLは実行せずテキストとして表示する', async () => {
    const markup = await renderList([{ ...listJob, post: { ...listJob.post, text: '<script>alert(1)</script>' } }])
    const preview = cardField(markup, 'post-text')
    expect(preview).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(preview).not.toContain('<script>')
  })

  test('カード一覧は3列グリッドのレスポンシブ構成で、各カードのフッターに詳細リンクを置く', async () => {
    const markup = await renderList([listJob, { ...listJob, postId: '1000000000000000002' }])
    expect(markup).toContain('data-slot="webhook-job-list"')
    expect(markup).toContain('grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3')
    const cards = jobCardsOf(markup)
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      const detail = card.querySelector('[data-field="detail-link"]')?.outerHTML
      expect(detail).toContain('判定詳細')
      expect(detail).toContain('data-slot="button"')
      expect(detail).toContain('data-variant="ghost"')
      expect(detail).toContain('lucide-chevron-right')
    }
  })

  test('カードヘッダーはアバター・アカウント名・一文字フォールバックを表示し、元投稿への外部リンクを維持する', async () => {
    for (const [screenName, label, initial] of [
      ['BIC_ABENO', 'あべのたん', 'あ'],
      ['synthetic_account', '@synthetic_account', 's']
    ]) {
      const markup = await renderList([{ ...listJob, post: { ...listJob.post, screenName } }])
      const account = cardField(markup, 'account')
      expect(account).toBeDefined()
      expect(account).toContain(`title="${label}"`)
      expect(account).toContain(`aria-label="${label}の元投稿を開く"`)
      expect(account).toContain(`href="${listJob.sourceUrl}"`)
      expect(account).toContain('target="_blank"')
      expect(account).toContain('rel="noopener noreferrer"')
      expect(account).toContain('data-slot="avatar"')
      expect(account).toContain('data-slot="avatar-fallback"')
      expect(account).toContain(`>${initial}</span>`)
      expect(account).toContain(`>${label}</span>`)
    }
  })

  test('登録済みアカウントはキャラクター名を表示し投稿リンクを維持する', async () => {
    const markup = await renderList([{ ...listJob, post: { ...listJob.post, screenName: 'BIC_ABENO' } }])
    expect(markup).toContain('あべのたん')
    expect(markup).not.toContain('@BIC_ABENO')
    expect(markup).toContain(`href="${listJob.sourceUrl}"`)
    expect(webhookAccountLabel('bic_abeno', characters)).toBe('あべのたん')
    expect(webhookAccountLabel('synthetic_account', characters)).toBe('@synthetic_account')
    const storeAccount = characters.find((entry) => !entry.character.is_biccame_musume && entry.character.twitter_id)
    if (storeAccount === undefined || storeAccount.character.twitter_id === undefined)
      throw new Error('Missing canonical non-character account fixture')
    expect(webhookAccountLabel(storeAccount.character.twitter_id, characters)).toBe(
      storeAccount.store?.name === undefined ? storeAccount.character.name : storeAccount.store.name
    )
  })

  test.each([
    ['announce', 0.7499, '告知'],
    ['start', 1, '開始'],
    ['ongoing', 0.99, '継続'],
    ['end', 0, '終了'],
    [null, null, '—']
  ] as const)(
    '投稿状態%sを処理状態から推測せず確率を付けずラベルだけで表示する',
    async (postStatus, probability, label) => {
      const markup = await renderList([
        { ...listJob, postStatus, postStatusProbability: probability, model: 'clef', confidence: 0 }
      ])
      expect(statusCell(markup)).toContain(`>${label}</span>`)
      expect(statusCell(markup)).not.toMatch(/\d%/)
      expect(markup).toContain('0.0%')
    }
  )

  test.each(['announce', 'start', 'ongoing', 'end', null] as const)(
    '対象外判定はAIの投稿状態%sより却下を優先する',
    async (postStatus) => {
      const markup = await renderList([
        {
          ...listJob,
          status: 'ignored',
          postStatus,
          postStatusProbability: postStatus === null ? null : 0.1,
          confidence: 0.038,
          eventId: null,
          eventTitle: null
        }
      ])
      expect(statusCell(markup)).toContain('>却下</span>')
      expect(markup).toContain('3.8%')
      expect(statusCell(markup)).not.toContain('>継続</span>')
      expect(markup).not.toContain('href="/events/')
    }
  )

  test('キーワード一致はAIの対象外判定と独立して表示する', async () => {
    const post = {
      ...listJob.post,
      screenName: 'bicpkanhonten',
      text: '限定ノベルティを先着で配布します。無くなり次第終了！'
    }
    expect(webhookKeywordLabel(post)).toBe('一致')
    const markup = await renderList([
      { ...listJob, post, status: 'ignored', confidence: 0.038, eventId: null, eventTitle: null }
    ])
    expect(cardField(markup, 'keyword')).toContain('>一致</span>')
    expect(statusCell(markup)).toContain('>却下</span>')
    expect(webhookKeywordLabel({ ...post, text: '本日は晴れです' })).toBe('不一致')
    expect(webhookKeywordLabel({ ...post, text: 'PCのキャンペーン終了' })).toBe('除外')
    expect(webhookKeywordLabel({ ...post, kind: 'retweet' })).toBe('除外')
    expect(webhookKeywordLabel({ ...post, screenName: 'synthetic_account' })).toBe('除外')
    expect(webhookKeywordLabel({ ...post, text: 'PCの名刺配布' })).toBe('一致')
    expect(markup).not.toContain('一致:')
  })

  test('受信履歴の精度は、親要素ではなく内側の span が font-mono と tabular-nums を持つ', async () => {
    const markup = await renderList([listJob])
    const card = jobCardsOf(markup)[0]
    const confidence = card?.querySelector('[data-field="confidence"]')
    expect(confidence?.getAttribute('class')).not.toContain('font-mono')
    expect(confidence?.getAttribute('class')).not.toContain('tabular-nums')
    expect(confidence?.innerHTML).toBe('<span class="font-mono tabular-nums">72.0%</span>')
  })

  test('未判定とイベント未紐付けには確率やリンクを捏造しない', async () => {
    const markup = await renderList([
      {
        ...listJob,
        postStatus: null,
        postStatusProbability: null,
        confidence: null,
        model: null,
        eventId: null,
        eventTitle: null
      }
    ])
    const card = jobCardsOf(markup)[0]
    expect(card?.querySelector('[data-field="confidence"]')?.text).toBe('—')
    expect(card?.querySelector('[data-field="post-status"]')?.text).toBe('—')
    expect(card?.querySelector('[data-field="event-name"]')?.text).toBe('—')
    expect(markup).not.toContain('未判定')
    const confidence = cardField(markup, 'confidence')
    expect(confidence).not.toContain('font-mono')
    expect(confidence).not.toContain('tabular-nums')
    expect(markup).not.toMatch(/\d+\.\d%/)
    expect(markup).not.toContain('href="/events/')
    expect(markup).not.toContain(listJob.eventUUID)
  })

  test('確率が0.75でも一覧は「告知」だけを出し、しきい値未満なら薄い文字色と理由のtitleが付く', async () => {
    const tentative = { ...listJob, postStatus: 'announce', postStatusProbability: 0.7499 } as const
    const markup = await renderList([tentative], 0.9)
    expect(statusCell(markup)).toContain('>告知</span>')
    expect(statusCell(markup)).not.toMatch(/\d%</)
    expect(statusCell(markup)).toContain('text-muted-foreground')
    expect(statusCell(markup)).toContain('title="確信度がしきい値(90%)未満のため未確定"')
  })

  test('しきい値は設定値から取り、ちょうど届く確率は確定として通常表示する', async () => {
    const markup = await renderList([{ ...listJob, postStatus: 'announce', postStatusProbability: 0.8 }], 0.8)
    expect(statusCell(markup)).toContain('>告知</span>')
    expect(statusCell(markup)).not.toContain('text-muted-foreground')
    expect(statusCell(markup)).not.toContain('title=')
    const lower = await renderList([{ ...listJob, postStatus: 'announce', postStatusProbability: 0.79 }], 0.8)
    expect(statusCell(lower)).toContain('title="確信度がしきい値(80%)未満のため未確定"')
  })

  test('しきい値を取得できない間と、対象外・未判定の行は通常の見た目にする', async () => {
    const low = { ...listJob, postStatus: 'announce', postStatusProbability: 0.3 } as const
    const loading = await renderList([low])
    expect(statusCell(loading)).toContain('>告知</span>')
    expect(statusCell(loading)).not.toContain('text-muted-foreground')
    expect(statusCell(loading)).not.toContain('title=')
    const ignored = await renderList([{ ...low, status: 'ignored' }], 0.9)
    expect(statusCell(ignored)).toContain('>却下</span>')
    expect(statusCell(ignored)).not.toContain('text-muted-foreground')
    const unknown = await renderList([{ ...low, postStatus: null, postStatusProbability: null }], 0.9)
    expect(statusCell(unknown)).toContain('>—</span>')
    expect(statusCell(unknown)).not.toContain('text-muted-foreground')
  })

  test('ステータスアイコン・連携状態・失敗時バッジを状態に応じて出す', async () => {
    const registered = await renderList([
      {
        ...listJob,
        status: 'registered',
        postStatus: 'announce',
        postStatusProbability: 0.95,
        draft: { characterIds: [], stores: ['abeno'], category: 'acsta', conditions: [] }
      }
    ])
    expect(statusCell(registered)).toContain('lucide-megaphone')
    expect(statusCell(registered)).toContain('bg-status-upcoming')
    expect(cardField(registered, 'confidence')).toContain('72.0%')
    expect(jobCardsOf(registered)[0]?.getAttribute('data-linked')).toBe('linked')
    expect(registered).not.toContain('連携済')
    expect(registered).toContain('bg-success/10')

    const failed = await renderList(
      [
        {
          ...listJob,
          status: 'failed',
          post: { ...listJob.post, kind: 'retweet' },
          postStatus: 'announce',
          postStatusProbability: 0.5
        }
      ],
      0.9
    )
    expect(failed).toContain('title="処理失敗"')
    expect(failed).toContain('>RT</span>')
    expect(statusCell(failed)).toContain('border-dashed')

    const ignored = await renderList([{ ...listJob, status: 'ignored', eventId: null, eventTitle: null }])
    expect(jobCardsOf(ignored)[0]?.getAttribute('data-linked')).toBe('unlinked')
    expect(ignored).not.toContain('連携済')
    expect(cardField(ignored, 'post-text')).toContain('text-muted-foreground')
    expect(statusCell(ignored)).toContain('lucide-circle-minus')
  })

  test('一致した投稿は一致ワード付近を切り出して太い赤字で強調し、全文をtitleに残す', async () => {
    const longText = [
      'おはようございます！今日もいい天気ですね。',
      '新商品のご案内や店内のおすすめ情報をお届けします。',
      '1階から5階までぜひゆっくり見て回ってください。',
      '本日よりあべのたん限定名刺を配布します！'
    ].join('\n')
    const markup = await renderList([
      {
        ...listJob,
        post: { ...listJob.post, screenName: 'BIC_ABENO', text: longText }
      }
    ])
    const preview = cardField(markup, 'post-text')
    expect(preview).toContain(`title="${longText}"`)
    expect(preview).toContain('>…本日よりあべのたん限定')
    expect(preview).toContain('<mark class="bg-transparent font-semibold text-link-foreground">名刺</mark>')
    expect(preview).toContain('<mark class="bg-transparent font-semibold text-link-foreground">配布</mark>')

    const mismatch = await renderList([
      {
        ...listJob,
        post: { ...listJob.post, screenName: 'BIC_ABENO', text: '本日は晴れです。よろしくお願いします。' }
      }
    ])
    expect(cardField(mismatch, 'post-text')).not.toContain('<mark')
  })

  test('同名の候補が複数ある投稿は一覧カード上で 1 行にまとめて件数を添える', async () => {
    const duplicateCandidates = [
      {
        ...listJob,
        item: '新宿3人娘のアイドルデザイン名刺',
        storeKey: 'shinjuku',
        status: 'held' as const,
        eventUUID: '550e8400-e29b-41d4-a716-446655440011',
        eventId: null,
        eventTitle: null
      },
      {
        ...listJob,
        item: '新宿3人娘のアイドルデザイン名刺',
        storeKey: 'shinjuku_west',
        status: 'held' as const,
        eventUUID: '550e8400-e29b-41d4-a716-446655440012',
        eventId: null,
        eventTitle: null
      },
      {
        ...listJob,
        item: '新宿3人娘のアイドルデザイン名刺',
        storeKey: 'shinjuku_east',
        status: 'held' as const,
        eventUUID: '550e8400-e29b-41d4-a716-446655440013',
        eventId: null,
        eventTitle: null
      }
    ]
    const markup = await renderList([{ ...listJob, candidates: duplicateCandidates }])
    const eventField = cardField(markup, 'event-name')
    expect([...(eventField === undefined ? [] : eventField.matchAll(/新宿3人娘のアイドルデザイン名刺/g))]).toHaveLength(
      1
    )
    expect(eventField).toContain('×3')
  })
})
