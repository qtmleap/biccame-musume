/**
 * e2e の spec が必ずどれかの Playwright 設定から実行されることを検証する。
 *   bun scripts/check-e2e-discovery.ts
 * 次のいずれかがあれば一覧を出力して 1 で終了する。
 * - どの設定の testMatch にも該当しない spec（書いたまま一度も実行されない）
 * - 該当するファイルが 1 つもない testMatch（改名・削除後の消し忘れ）
 */
import { dirname, relative, resolve } from 'node:path'
import type { PlaywrightTestConfig } from '@playwright/test'

type Pattern = string | RegExp
type LoadedConfig = { path: string; testDir: string; patterns: Pattern[] }

const root = resolve(import.meta.dirname, '..')
// Playwright の既定の testMatch。
const DEFAULT_TEST_MATCH = '**/*.{spec,test}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'

// 条件付きの設定も全経路を数えられるよう、読み込む前に専用ランナーが渡す環境変数を補う。
process.env.A15_CANDIDATES = '1'
process.env.A15_VOTE_STATE = '.cache/a15/vote-state.discovery'

const scan = (pattern: string) =>
  [...new Bun.Glob(pattern).scanSync({ cwd: root })].filter((path) => !path.includes('node_modules/')).sort()

const toPatterns = (testMatch: PlaywrightTestConfig['testMatch']): Pattern[] => {
  if (testMatch === undefined) return [DEFAULT_TEST_MATCH]
  return typeof testMatch === 'string' || testMatch instanceof RegExp ? [testMatch] : [...testMatch]
}

const loadConfig = async (path: string): Promise<LoadedConfig> => {
  const absolute = resolve(root, path)
  const { default: config }: { default: PlaywrightTestConfig } = await import(absolute)
  const testDir = config.testDir === undefined ? '.' : config.testDir
  return { path, testDir: resolve(dirname(absolute), testDir), patterns: toPatterns(config.testMatch) }
}

// Playwright と同じく絶対パスに対して照合し、区切りのないパターンはどの階層のファイル名にも一致させる。
const matches = (pattern: Pattern, spec: string) => {
  const absolute = resolve(root, spec)
  if (pattern instanceof RegExp) return pattern.test(absolute)
  return new Bun.Glob(pattern.startsWith('**/') ? pattern : `**/${pattern}`).match(absolute)
}

const specs = [...scan('e2e/**/*.spec.ts'), ...scan('e2e/**/*.test.ts')]
const configPaths = ['playwright.config.ts', ...scan('e2e/**/*.config.ts')].filter(
  (path) => !path.endsWith('vite.config.ts')
)
const configs = await Promise.all(configPaths.map(loadConfig))

const ownSpecs = (config: LoadedConfig) => specs.filter((spec) => resolve(root, spec).startsWith(`${config.testDir}/`))
const orphans = specs.filter(
  (spec) => !configs.some((config) => ownSpecs(config).includes(spec) && config.patterns.some((p) => matches(p, spec)))
)
const stale = configs.flatMap((config) =>
  config.patterns
    .filter((pattern) => !ownSpecs(config).some((spec) => matches(pattern, spec)))
    .map((pattern) => `${relative(root, resolve(root, config.path))}: ${pattern}`)
)

if (orphans.length > 0) {
  console.error('Specs that no Playwright config runs:')
  for (const spec of orphans) console.error(`  - ${spec}`)
}
if (stale.length > 0) {
  console.error('testMatch entries that match no spec:')
  for (const entry of stale) console.error(`  - ${entry}`)
}
if (orphans.length > 0 || stale.length > 0) process.exit(1)
console.log(`All ${specs.length} e2e specs are covered by ${configs.length} Playwright configs.`)
