import { resolve } from 'node:path'
import { type ApiContext, createApi } from './api'
import { readMeta, readPosts } from './store-io'
import { readEmulatedEvents, readJudgements } from './store-judgements'
import {
  readCharacterNames,
  readGapEvents,
  readGold,
  readLabels,
  readStoreAccounts,
  writeLabels
} from './store-metadata'

// .cache/event-detect/ 配下の入出力。どれもローカルのファイルで、外部には書かない。
// ビューワは bun dev（vite = node）上でも読み込むので、Bun 専用の API は使わない。
// 実装は store-io.ts・store-metadata.ts・store-judgements.ts にあり、ここから再エクスポートする。

export {
  convertArchive,
  convertArchivePages,
  type Meta,
  MetaSchema,
  readArchiveState,
  readJsonLines,
  readMeta,
  readPosts,
  writeAtomic
} from './store-io'
export { EMULATED_FILE, type EmulatedRecord, readEmulatedEvents, readJudgements } from './store-judgements'
export {
  readCharacterNames,
  readGapEvents,
  readGold,
  readLabels,
  readStoreAccounts,
  readStoreBirthdays,
  readStoreNames,
  writeGold,
  writeLabels
} from './store-metadata'

/**
 * prepare 済みの .cache/event-detect を読み込み、ビューワの API を作る。手動ラベルだけを書き戻す。
 * 判定のキャッシュ（judge・extract・clef）と emulate の結果もここで 1 回読む。serve は posts.jsonl・meta.json・
 * gold.json・emulated-v1.json が変わったときしか読み直さないので、判定が増えても反映は再起動かデータの更新まで待つ。
 */
export const loadViewerApi = async (options: { dir: string; charactersPath: string; now: ApiContext['now'] }) => {
  const labelsPath = resolve(options.dir, 'labels.json')
  const [posts, gold, accounts, characterNames, labels, meta, judgements, emulated] = await Promise.all([
    readPosts(resolve(options.dir, 'posts.jsonl')),
    readGold(resolve(options.dir, 'gold.json')),
    readStoreAccounts(options.charactersPath),
    readCharacterNames(options.charactersPath),
    readLabels(labelsPath),
    readMeta(resolve(options.dir, 'meta.json')),
    readJudgements(options.dir),
    readEmulatedEvents(options.dir)
  ])
  return createApi({
    posts,
    events: gold.events,
    accounts,
    characterNames,
    source: {
      archive: meta.archive,
      complete: meta.complete,
      pages: meta.pages,
      goldFetchedAt: gold.fetchedAt
    },
    labels,
    judgements,
    emulated,
    saveLabels: (next) => writeLabels(labelsPath, next),
    // gaps コマンドの実行結果は、実行のたびにビューワを再起動しなくても反映する
    readGapEvents: () => readGapEvents(resolve(options.dir, 'gap-events.json')),
    now: options.now
  })
}
