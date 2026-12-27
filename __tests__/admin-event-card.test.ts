import { describe, expect, test } from 'bun:test'
import type { Event } from '@biccame/shared/schemas/event.dto'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import dayjs from 'dayjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EventCard } from '@/components/admin/event-card'

const ongoing: Event = {
  uuid: '550e8400-e29b-41d4-a716-446655440001',
  title: 'アクキー配布',
  category: 'ackey',
  stores: ['akiba'],
  characterIds: ['akiba'],
  conditions: [],
  startDate: dayjs('2026-10-01').toDate(),
  createdAt: dayjs('2026-10-01').toDate(),
  updatedAt: dayjs('2026-10-01').toDate(),
  status: 'ongoing',
  daysUntil: 0,
  isVerified: true,
  isPreliminary: false,
  interestedCount: 0,
  completedCount: 0
}
const ended: Event = { ...ongoing, status: 'ended', endedAt: dayjs('2026-10-02').toDate() }

const renderCard = async (event: Event, isAuthenticated = true) => {
  const routeTree = createRootRoute({
    component: () => createElement(EventCard, { event, index: 0, onDelete: () => {}, isAuthenticated })
  })
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/'] }) })
  await router.load()
  return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

const buttonsOf = (markup: string) =>
  [...markup.matchAll(/<(button|a)\b[^>]*data-slot="[^"]*"[^>]*>.*?<\/\1>/g)].map(([html]) => ({
    html,
    label: html.replace(/<[^>]*>/g, '').trim()
  }))

describe('管理画面のイベントカード', () => {
  test('終了は薄くせず、終了バッジ・控えめな面・無彩色のテープで示す', async () => {
    const markup = await renderCard(ended)
    expect(markup).toContain('>終了</span>')
    expect(markup).toContain('var(--muted)')
    expect(markup).toContain('bg-zinc-300/80')
    expect(markup).not.toContain('grayscale')
    // disabled:opacity-50（ボタンの既定）以外に、要素を薄くするクラスを置かない。
    expect(markup).not.toMatch(/(?<![\w:-])opacity-\d/)
    const active = await renderCard(ongoing)
    expect(active).toContain('bg-yellow-200/80')
    expect(active).not.toContain('var(--muted)')
  })

  test.each([
    ['開催中', ongoing],
    ['終了', ended]
  ] as const)('%sでも4つの操作を有効なまま出し、削除は塗りではない赤字にする', async (_, event) => {
    const buttons = buttonsOf(await renderCard(event))
    expect(buttons.map(({ label }) => label)).toEqual(['詳細', 'コピー', '編集', '削除'])
    for (const { html } of buttons) {
      expect(html).toContain('data-variant="outline"')
      expect(html).not.toContain('disabled=""')
    }
    expect(buttons[3]?.html).toContain('text-link-foreground!')
  })

  test('操作は狭いカードで2列に折り返し、未認証では詳細だけを出す', async () => {
    expect(await renderCard(ongoing)).toContain('grid grid-cols-2 @xs:flex')
    expect(buttonsOf(await renderCard(ongoing, false)).map(({ label }) => label)).toEqual(['詳細'])
  })
})
