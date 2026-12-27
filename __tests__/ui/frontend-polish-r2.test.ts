import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GanttHeader } from '@/components/events/gantt/gantt-header'
import { GanttMonthSelector } from '@/components/events/gantt-chart-parts'
import { discordStatus, renderSettings } from '../fixtures/bot-configuration'

const appRoot = resolve(import.meta.dirname, '../../workers/web/src/app')

const readApp = (path: string) => readFileSync(resolve(appRoot, path), 'utf8')

const openingTags = (path: string, name: string) =>
  [...readApp(path).matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map(([tag]) => tag)

const themeTokens = (theme: 'light' | 'dark') =>
  new Map(
    [...readApp(`themes/${theme}.css`).matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value])
  )

type NodeProps = { children?: ReactNode; id?: string; className?: string }

const collectElements = (node: ReactNode): ReactElement<NodeProps>[] => {
  if (Array.isArray(node)) return node.flatMap(collectElements)
  if (!isValidElement<NodeProps>(node)) return []
  return [node, ...collectElements(node.props.children)]
}

describe('テーマトークン', () => {
  test.each(['limited-card', 'regular-card', 'ackey', 'acsta', 'other', 'ended'])(
    'ダークの --gantt-%s は淡色ではなく 800/900 番台の塗り',
    (name) => {
      expect(themeTokens('dark').get(`gantt-${name}`)).toMatch(/^var\(--color-[a-z]+-(800|900)\)$/)
    }
  )

  test('ダークのガント文字色は zinc-50', () => {
    expect(themeTokens('dark').get('gantt-foreground')).toBe('var(--color-zinc-50)')
  })

  test.each([
    ['calendar-sunday', 'rose-700'],
    ['calendar-saturday', 'blue-700'],
    ['destructive', 'red-700']
  ])('ライトの --%s は %s', (name, color) => {
    expect(themeTokens('light').get(name)).toBe(`var(--color-${color})`)
  })

  test.each(['badge-epic', 'badge-epic-foreground'])('%s は登録され、両テーマで定義される', (name) => {
    expect(readApp('themes/default.css')).toMatch(new RegExp(`--color-${name}:\\s*var\\(--${name}\\);`))
    expect(themeTokens('light').has(name)).toBe(true)
    expect(themeTokens('dark').has(name)).toBe(true)
  })
})

describe('タイムテーブル', () => {
  test('スクロールの説明文は画面に出さず、読み上げにだけ残す', () => {
    const tree = GanttHeader({ monthOffset: 0, onMonthSelect: () => {}, onToday: () => {} })
    const hint = collectElements(tree).find(({ props }) => props.id === 'gantt-scroll-hint')
    expect(hint).toBeDefined()
    expect(String(hint?.props.className).split(/\s+/)).toContain('sr-only')
  })

  test('内部の詳細リンクに外部リンクのアイコンを付けない', () => {
    const source = readApp('components/events/gantt/gantt-row.tsx')
    expect(source).toContain("to='/events/$uuid'")
    expect(source).not.toContain('<ExternalLink')
  })

  test('月ボタンは選択中の1つだけ aria-pressed になる', () => {
    const markup = renderToStaticMarkup(createElement(GanttMonthSelector, { monthOffset: 1, onSelect: () => {} }))
    const pressed = [...markup.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag.match(/aria-pressed="(\w+)"/)?.[1])
    expect(pressed).toEqual(['false', 'false', 'false', 'true', 'false'])
  })
})

describe('公開画面のコントラストと選択状態', () => {
  test('フッターはホバーでブランド色の文字にしない', () => {
    expect(readApp('components/common/footer.tsx')).not.toContain('hover:text-brand')
  })

  test('一覧カードのアバター代替文字は muted 配色', () => {
    const tags = openingTags('components/character-list-card.tsx', 'AvatarFallback')
    expect(tags).toHaveLength(1)
    expect(tags[0]).toContain('bg-muted text-muted-foreground')
    expect(tags[0]).not.toMatch(/bg-brand|text-brand/)
  })

  // index.css の outline 上書きが選択中の配色を消すため、選択中は outline 以外の variant にする。
  test.each([
    ['components/characters/character-visit-button.tsx', 'visited'],
    ['components/characters/character-favorite-button.tsx', 'favored']
  ])('%s は選択中に outline を使わない', (path, state) => {
    const source = readApp(path)
    expect(source).toMatch(new RegExp(`variant=\\{\\s*${state}\\s*\\?\\s*'(?!outline')[\\w-]+'\\s*:\\s*'outline'`))
    expect(source).not.toMatch(/\bvariant='outline'/)
  })

  test('イベント統計は件数を半透明にしない', () => {
    const source = readApp('components/events/event-stats-badges.tsx')
    const buttons = [...source.matchAll(/<button\b[\s\S]*?<\/button>/g)].map(([block]) => block)
    expect(buttons).toHaveLength(2)
    for (const block of buttons) {
      expect(block).toContain("<span className='tabular-nums'>")
      // アイコン自体を薄くするのは許容し、ボタンと件数の側だけを調べる。
      expect(block.replace(/<(Heart|Award)\b[\s\S]*?\/>/g, '')).not.toContain('opacity-50')
    }
  })
})

describe('管理画面の見た目と操作', () => {
  test('終了イベントのカードを半透明や白黒にしない', () => {
    const source = readApp('components/admin/event-card.tsx')
    expect(source).not.toMatch(/(?<!disabled:)\bopacity-50\b/)
    expect(source).not.toMatch(/\bgrayscale\b/)
  })

  test('カテゴリ選択は TabsList / TabsTrigger を使う', () => {
    const source = readApp('components/admin/event-list.tsx')
    expect(source).toMatch(/<TabsList\b/)
    expect(source).toMatch(/<TabsTrigger\b[\s\S]{0,200}?value=\{category\}/)
    expect(source).not.toMatch(/setActiveTab\(category\)/)
  })

  const renderButtons = async () => {
    const markup = await renderSettings(discordStatus('valid'), true)
    const buttons = [...markup.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => ({
      tag: String(button.match(/^<button\b[^>]*>/)?.[0]),
      label: button.replace(/<[^>]*>/g, '').trim()
    }))
    return { markup, buttons }
  }

  test('投稿設定は読み取り専用で開き、編集ボタンを持つ', async () => {
    const { markup, buttons } = await renderButtons()
    expect(buttons.map(({ label }) => label)).toContain('編集')
    const fields = [
      ...[...markup.matchAll(/<input\b[^>]*>/g)].map(([tag]) => tag),
      ...buttons.filter(({ tag }) => tag.includes('role="combobox"')).map(({ tag }) => tag)
    ]
    expect(fields.filter((tag) => !/\s(disabled|readonly)=""/i.test(tag))).toEqual([])
  })

  test('送信テストはブランド色の塗りボタンにしない', async () => {
    const { buttons } = await renderButtons()
    const send = buttons.find(({ label }) => label === '送信テスト')
    expect(send).toBeDefined()
    expect(send?.tag).not.toMatch(/(?<![\w:-])bg-brand(?![\w/-])/)
  })

  test('受信履歴の一致キーワードはリンク色で強調する', () => {
    const tags = openingTags('components/admin/webhook-job-card.tsx', 'mark')
    expect(tags).toHaveLength(1)
    expect(tags[0]).toContain('text-link-foreground')
    expect(tags[0]).not.toContain('text-destructive')
  })

  test('受信履歴のアバター代替文字は muted 配色', () => {
    const tags = openingTags('components/admin/webhook-job-card.tsx', 'AvatarFallback')
    expect(tags).toHaveLength(1)
    expect(tags[0]).toContain('bg-muted')
    expect(tags[0]).toContain('text-muted-foreground')
    expect(tags[0]).not.toMatch(/bg-brand|text-brand/)
  })
})
