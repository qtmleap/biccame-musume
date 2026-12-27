import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BotActionConfirmation } from '@/components/admin/bot-action-confirmation'
import { BotSettingsLayout } from '@/components/admin/bot-settings-layout'
import { StoreAccess } from '@/components/characters/detail/store-info-items'
import { Button } from '@/components/ui/button'

const webRoot = resolve(import.meta.dirname, '../../workers/web')
const appRoot = resolve(webRoot, 'src/app')

const readApp = (path: string) => readFileSync(resolve(appRoot, path), 'utf8')

describe('ピンチズーム (WCAG 1.4.4)', () => {
  const html = readFileSync(resolve(webRoot, 'index.html'), 'utf8')

  test('viewport meta が拡大を禁止しない', () => {
    expect(html).toContain('name="viewport"')
    expect(html).not.toMatch(/user-scalable\s*=\s*(no|0)/i)
    expect(html).not.toMatch(/maximum-scale\s*=\s*1(\.0+)?(?![\d.])/i)
  })
})

describe('テーマ切り替え', () => {
  test('main.tsx は next-themes の ThemeProvider でルーターを包む', () => {
    const source = readApp('main.tsx')
    expect(source).toMatch(/import\s*\{[^}]*\bThemeProvider\b[^}]*\}\s*from\s*'next-themes'/)
    const opening = source.match(/<ThemeProvider\b[^>]*>/)
    expect(opening).not.toBeNull()
    const tag = String(opening?.[0])
    expect(tag).toMatch(/\battribute=(['"])class\1/)
    expect(tag).toMatch(/\benableSystem\b(?!=\{false\})/)
    const router = source.indexOf('<RouterProvider')
    expect(router).toBeGreaterThan(source.indexOf('<ThemeProvider'))
    expect(router).toBeLessThan(source.indexOf('</ThemeProvider>'))
  })

  test('header.tsx は解決済みテーマで切り替え、生の system と比較しない', () => {
    const source = readApp('components/common/header.tsx')
    expect(source).toMatch(/\bresolvedTheme\b/)
    expect(source).toMatch(/\bsetTheme\(/)
    expect(source).not.toMatch(/\btheme\s*[!=]==?\s*['"]system['"]/)
    expect(source).not.toMatch(/\bsetTheme\(\s*theme\b/)
  })
})

type NodeProps = { children?: ReactNode; variant?: string; className?: string }

const collectElements = (node: ReactNode): ReactElement<NodeProps>[] => {
  if (Array.isArray(node)) return node.flatMap(collectElements)
  if (!isValidElement<NodeProps>(node)) return []
  return [node, ...collectElements(node.props.children)]
}

describe('管理画面', () => {
  test('BotSettingsLayout は __root の内側に <main> を重ねない', async () => {
    const routeTree = createRootRoute({
      component: () =>
        BotSettingsLayout({ title: '見出し', description: '説明', children: createElement('p', null, '本文') })
    })
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ['/'] }) })
    await router.load()
    const markup = renderToStaticMarkup(createElement(RouterProvider, { router }))
    expect(markup).toContain('本文')
    expect(markup).not.toMatch(/<main\b/)
  })

  test('event-list は alert ではなく toast.error で失敗を知らせる', () => {
    const source = readApp('components/admin/event-list.tsx')
    expect(source).toMatch(/\btoast\.error\(/)
    expect(source).not.toMatch(/\balert\s*\(/)
  })

  // AlertDialog は Portal のため SSR に出ない。hooks を持たないので要素ツリーを直接調べる。
  const confirmIsRed = (extra: { destructive?: boolean }) => {
    const tree = BotActionConfirmation({
      open: true,
      onOpenChange: () => {},
      title: '確認',
      description: '説明',
      actionLabel: '実行する',
      isPending: false,
      onConfirm: async () => {},
      ...extra
    })
    const buttons = collectElements(tree).filter((element) => element.type === Button)
    expect(buttons).toHaveLength(1)
    return buttons.some(
      ({ props }) => props.variant === 'destructive' || /(^|\s)bg-destructive(\s|\/|$)/.test(String(props.className))
    )
  }

  test('BotActionConfirmation は destructive のときだけ実行ボタンを赤くする', () => {
    expect(confirmIsRed({ destructive: true })).toBe(true)
    expect(confirmIsRed({ destructive: false })).toBe(false)
    expect(confirmIsRed({})).toBe(false)
  })

  test('webhook-job-detail は「対象外にする」だけを destructive にする', () => {
    expect(readApp('components/admin/webhook-job-detail.tsx')).toContain("destructive={confirmAction === 'reject'}")
  })
})

describe('コントラスト', () => {
  test('PageViewCounter は低コントラストの text-white/60 を使わない', () => {
    expect(readApp('components/common/page-view-counter.tsx')).not.toContain('text-white/60')
  })
})

describe('入れ子の操作要素', () => {
  const hasButtonInsideLink = (source: string) =>
    [...source.matchAll(/<Link\b[\s\S]*?<\/Link>/g)].some(([block]) => /<(Button|button)\b/.test(block))

  test('検出器は Link 内の Button を見つけ、Button asChild は許可する', () => {
    expect(hasButtonInsideLink("<Link to='/a'>\n  <Button>a</Button>\n</Link>")).toBe(true)
    expect(hasButtonInsideLink("<Button asChild>\n  <Link to='/a'>a</Link>\n</Button>")).toBe(false)
  })

  test.each([
    'routes/characters/$id/index.tsx',
    'routes/admin/events/index.tsx',
    'routes/admin/event-groups/index.tsx',
    'components/admin/event-card.tsx',
    'components/admin/event-group-list.tsx'
  ])('%s は Link の中にボタンを置かない', (path) => {
    expect(hasButtonInsideLink(readApp(path))).toBe(false)
  })
})

describe('ダークモードの立ち絵', () => {
  // 白背景前提の立ち絵は、ダークモードでも明色の土台が必要。/30 のような半透明の白は土台とみなさない。
  const LIGHT_BACKING = /dark:bg-foreground(?![\w/-])|(?<![\w:-])bg-white(?![\w/-])/

  test.each([
    'components/character-list-card.tsx',
    'components/store-list-item.tsx',
    'components/events/comments/comment-item.tsx',
    'components/events/comments/comment-form.tsx',
    'components/ranking/ranking-podium.tsx',
    'components/ranking/ranking-row.tsx',
    'routes/admin/comments/index.tsx'
  ])('%s は明色の土台を持つ', (path) => {
    expect(readApp(path)).toMatch(LIGHT_BACKING)
  })

  test('mix-blend-multiply を使う全箇所は、包んでいる Avatar が明色の土台を持つ', () => {
    const usages = readdirSync(appRoot, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.tsx'))
      .flatMap((path) => {
        const source = readApp(path)
        return [...source.matchAll(/mix-blend-multiply(?![^\n]*\*\/\})/g)].map((match) => {
          const before = source.slice(0, match.index)
          // 無関係な要素の bg-white を拾わないよう、直近の <Avatar から該当箇所までだけを見る。
          const wrapper = [...before.matchAll(/<Avatar(?=[\s>])/g)].at(-1)
          return { at: `${path}:${before.split('\n').length}`, context: wrapper ? before.slice(wrapper.index) : '' }
        })
      })
    expect(usages.length).toBeGreaterThan(0)
    expect(usages.filter(({ context }) => !LIGHT_BACKING.test(context)).map(({ at }) => at)).toEqual([])
  })
})

describe('PWA 更新通知', () => {
  test('update-prompt は閉じる操作を持つ', () => {
    expect(readApp('components/pwa/update-prompt.tsx')).toMatch(/aria-label=(['"])閉じる\1|<X\b/)
  })
})

describe('所在地マップ', () => {
  test('利用者向けの文言に .env を出さない', () => {
    // コメントを除いた出力を調べる。import.meta.env の参照は対象外。
    const code = new Bun.Transpiler({ loader: 'tsx' }).transformSync(readApp('routes/location/index.tsx'))
    expect(code).not.toMatch(/(?<!import\.meta)\.env\b/)
  })
})

describe('店舗のアクセス情報', () => {
  test('同じ駅が複数回載っても key が重複しない', () => {
    const tree = StoreAccess({
      access: [
        { station: '天王寺駅', lines: ['JR'] },
        { station: '天王寺駅', lines: ['Osaka Metro'] }
      ]
    })
    const keys = collectElements(tree).flatMap(({ key }) => (key === null ? [] : [key]))
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
    expect(readApp('components/characters/detail/store-info-items.tsx')).not.toMatch(
      /key=\{(station\.name|item\.station)\}/
    )
  })
})

describe('テーマトークン登録', () => {
  test('default.css の @theme inline に --color-link-foreground が登録されている', () => {
    expect(readApp('themes/default.css')).toMatch(/--color-link-foreground:\s*var\(--link-foreground\);/)
  })
})
