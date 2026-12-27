import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { ClefModelSchema } from '@biccame/shared/event-detect/clef'
import { analyze } from '../analysis'
import { CLEF_PRICE_PER_MILLION } from '../clef-run'
import { readGold, readPosts, readStoreAccounts, readStoreNames } from '../store'
import { clefVerifier, VERIFY_VERSION } from '../verify'

// event-detect コマンドの引数の解釈と、サブコマンドが共有する読み込み・オプションの組み立て。

export const HELP_TEXT = `Usage: bun scripts/event-detect.ts <prepare|report|eval|judge|extract|emulate|gaps|clef|seed|serve> [options]
  prepare --archive PATH  list-timeline の posts.jsonl (default: .cache/list-timeline/year/posts.jsonl)
          --pages         posts.jsonl ではなく同じアーカイブの pages/*.json から読む（取得中でも最新）
          --skip-posts    投稿の変換を省き、正解データだけ取り直す
          --skip-gold     正解データの取得を省く
          各店舗アカウントの、擬人化記念日（characters.json の birthday、JST）より前の投稿は除く
  report  [--json]        絞り込みの段階・取りこぼし・登録漏れ候補を表示する
  eval    正解データに対して Clef / Clef-flash を流し、項目ごとの正解率を比べる
          --endpoint URL  decide API (default: http://127.0.0.1:15175/api/admin/event-detect/decide)
          --models LIST   clef,clef-flash (default: 両方)
          --negatives N   正解なしの通過投稿から抽出する件数 (default: 200)
          --dropped N     キーワードで落ちた投稿から抽出する件数 (default: 200)
          --concurrency N 同時リクエスト数 (default: 4)
          --limit N       評価する投稿数の上限（試運転用）
  extract 通過した投稿から配布イベントを抽出する（質問 v2、1 投稿から複数件）。オプションは judge と同じ
  emulate 抽出済みの投稿を店舗ごとに古い順に読み、イベント一覧を作って D1 と突き合わせる
          --since / --before で読む期間、--eval-from / --eval-until で D1 と比べる期間を指定
          --verify clef|clef-flash  「新規」と判断された言及を Clef で再確認し、既存のイベントなら合流させる
          --verify-threshold P      合流させる確率のしきい値 (default: 0.7)
          --endpoint URL            Clef の decide API（eval と同じ）。再確認は同時 6 件まで
  gaps    登録漏れ候補の投稿を店舗ごとに古い順に読み、同じイベントをまとめて言及回数つきの一覧にする（gap-events.json）
          未抽出の投稿は抽出してから読む。--since / --before は使わない（候補は分析から決まる）
          --verify clef|clef-flash  「新規」と判断された言及を Clef で再確認し、既存のイベントなら合流させる
          --verify-threshold P      合流させる確率のしきい値（emulate と同じ）
          --endpoint URL            Clef の decide API（emulate と同じ）
          --concurrency N           同時リクエスト数（抽出 16 / 照合 32）
          環境変数 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN が必要
  clef    emulate が作ったイベントの代表投稿（そのイベントを作った最初の言及。同じ投稿は 1 件にまとめる）を Clef で判定し、
          is_event の確率を .cache の clef/ に保存する（保存済みは呼ばない）。事前に emulate が必要
          1 件の失敗では止まらず、失敗した投稿があれば終了コード 1 で終わる。再実行すると失敗した分だけを呼び直す
          --model clef|clef-flash  使うモデル (default: clef。入力 100 万トークンあたり $${CLEF_PRICE_PER_MILLION.clef} / $${CLEF_PRICE_PER_MILLION['clef-flash']})
          --since ISO / --before ISO  代表投稿の時刻での絞り込み（judge と同じ）
          --endpoint URL   decide API（eval と同じ）
          --concurrency N  同時リクエスト数 (default: 8)
          --limit N        判定する件数の上限（試運転用。絞り込みの後の先頭 N 件）
  seed    emulate が作った LLM イベントのうち、Clef の判定も通ったものを、ローカル D1 にイベントとして作る（INSERT のみ。既存の行は変えない）
          対象: 代表投稿（最初の言及）の Clef の確率がしきい値以上 / 開始日あり / 期間内 / 本番 D1（gold.json）に同じ投稿の言及が無く、同じ店舗の同じ開始日のイベントも無い / ローカル D1 に同じ店舗の同じ開始日のイベントが無い / 参考 URL を 1 件以上作れる / 店舗キーが characters.json にある / 店舗がビッカメ娘（characters.json の character.is_biccame_musume が true。ビックカメラ・ビックシムたん・ナイセン・お偉いたん・Airたんは対象外）/ アプリの StoreKeySchema にある
          タイトルは D1 の命名規範に合わせる。既定は Claude Haiku 5.5 で命名する（--titles llm）: item・カテゴリ・開始日・店舗のキャラ名/店舗名（入れてはいけない語）・代表的な投稿本文に、D1 のタイトルの手本（gold.json から実行時に作る）を添えて聞く
          命名の結果は .cache/event-detect/seed-title/<モデル>/<バージョン>/ に保存し、保存済みは呼ばない（dry-run でも呼ぶ。後の --apply では呼ばない）。1 件の失敗では止まらない（--apply は命名に失敗が残っていれば書かずに止まる。再実行で失敗分だけ呼ぶ）
          題は検査する（空でない / 30 文字以内 / 括弧類なし / キャラ名・店舗名なし / D1 に同じ題の企画があるなら配布物の種別が同じ）。落ちたらルールベースの題（LLM の item からキャラ名・店舗名を除き、表記を寄せる。季節は開始月から補う。日本語の間の空白は詰める）を使い、理由をレポートに残す。ルールの題も括弧類・説明語・汎用名（グッズ）・キャラ名などで検査し、落ちたイベントは作らない（段階表とログとレポートに残る）
          配布数（quantity）が 10 未満のものは「おひとり様 N 枚」の読み違い、1000 を超えるものは名刺以外の配布物や店舗全体の総数の読み違いとして捨てる（limited_quantity なし・配布条件は everyone。確認済みの最大は 200）
          参考 URL は言及の種別ごとに最初の 1 件（announce / start / end）。最初の告知か開始の言及がリプライのイベントは作らない（リプライを飛ばして次の投稿を選ぶことはしない）。終了のリプライは可。is_verified は false、配布条件は先着（配布数あり）か誰でも
          終了予定日も終了日も無いイベントは、最後の言及から 30 日以上たっていれば、最後の言及の日（JST）を終了日（ended_at）に推定で入れる（30 日未満は今も配布中かもしれないので null）
          終了が分からないまま止まっているイベント（終了予定日も終了日も無く、最後の言及が開始日より前で終了日を推定できず、開始が基準日の 30 日以上前）は作らない（アプリが永久に「開催中」と表示するため。命名の前に除くので Haiku も呼ばない）
          カテゴリは LLM の判定のまま作るが、題（命名後）がアクスタ・アクリルスタンドで、アクキー・キーホルダーを含まない other は acsta にする（アクスタ+アクキーセットのような題や、ackey・名刺は変えない）。D1 の同名の題との種別の照合では acsta と other を同じとみなす
          既定は --dry-run（書かない。レポートと件数だけ出す）。書くのは --apply のときだけで、書く前に .cache/event-detect/seed-backup-<時刻>.sqlite に VACUUM INTO でバックアップする
          書き込み先は .wrangler/state 配下のローカル D1 だけ（それ以外のパスは拒否。wrangler は使わない）。dev サーバーが使用中でも、短い 1 トランザクションで書く
          --dry-run / --apply       --apply と --dry-run を両方付けたら dry-run
          --clef-threshold P        Clef の is_event の確率のしきい値 (default: 0.7)
          --since D / --before D    開始日（JST、YYYY-MM-DD）の期間。since 以上・before 未満 (default since: 2023-01-01)
          --all-years               既定の下限（2023-01-01）を外す（--since / --before を明示すればそれは効く）
          --limit N                 作るイベントを開始日の新しい順に先頭 N 件に絞る（試運転用）
          --titles llm|rule         タイトルの付け方 (default: llm。rule は命名せずルールベースの題だけ。環境変数 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN は llm のときだけ要る)
          --concurrency N           命名の同時リクエスト数 (default: 16)
          --force                   ローカル D1 の既存行との照合を省く（二重に作る恐れがあるので通常は使わない）
          --report PATH             作るイベントの一覧（JSON）の出力先 (default: .cache/event-detect/seed-report.json。.cache 配下のみ)。--dry-run でも書く
          --db PATH                 ローカル D1 の SQLite (default: .wrangler/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite)
  seed --fix  すでに作った自動作成分（is_verified=0）を今の規則で直す。確認済み（is_verified=1）の行は変えない（5 の acsta への付け替えだけ category を変える）。--dry-run が既定で、1 回のバックアップ・1 トランザクションで書く
          1. 告知か開始の参考 URL がリプライの投稿のイベント、または店舗がビッカメ娘ではない（characters.json の character.is_biccame_musume が false）イベントは、イベントごと削除する（子の行も明示的に消す）。他のテーブル（user_events など）が参照していれば削除せずに報告する。参考 URL の行を差し替えることはしない（終了のリプライは問題にしない）。削除の理由（リプライだけ / 店舗だけ / 両方）を数える
          2. 削除しないイベントのうち、終了予定日も終了日も無く、最後の言及から 30 日以上たったものに、最後の言及の日を ended_at として入れる
          3. 削除しないイベントのうち、配布数が 1000 を超えるものは、limited_quantity を null、配布条件を everyone（quantity なし）にする
          4. 終了が分からないまま止まっているイベント（終了予定日も終了日も無く、最後の言及が開始日より前で終了日を推定できず、開始が基準日の 30 日以上前）は、2 を先に評価して入らなかったものを削除する（最後の言及が最近のものは残す。他のテーブルが参照していれば削除しない）
          5. 題がアクスタ・アクリルスタンドで、アクキー・キーホルダーを含まない category=other のイベントを acsta に付け替える（updated_at も更新）。確認済み（is_verified=1）の行も対象。削除するイベントは対象外。アクキーと一緒の題・ackey / 名刺のカテゴリは変えずに一覧で報告する
          イベントと emulate のイベントの対応は、--from-report のレポートの (店舗, 開始日, 題, 作成時刻) で 1 対 1 に引く。引けなかったイベントは触らない
          --from-report PATH        対応付けに使う seed --apply のレポート（繰り返し指定できる。default: .cache/event-detect/seed-report-applied.json と seed-report-applied-allyears.json）
          --report PATH             直しの計画（JSON）の出力先 (default: .cache/event-detect/seed-fix-report.json。.cache 配下のみ)。--dry-run でも書く
          --acsta-sql PATH          本番 D1 用の SQL の出力先（.cache 配下のみ）。gold.json（本番の確認済みイベント）のうち 5 の規則に当たるものを UPDATE events SET category='acsta' ... AND category='other' で 1 行 1 件書き、ローカル D1 の同じ id の行と照合する。実行はしない。省略すると作らない
          --dry-run / --apply / --db は seed と同じ
  judge   通過した投稿を Claude Haiku 5.5 で判定し .cache の judge/ に保存する（保存済みは呼ばない）
          --before ISO    この時刻より前の投稿だけ（例: 2025-10-07T15:00:00Z）
          --since ISO     この時刻以降の投稿だけ
          --concurrency N 同時リクエスト数 (default: 16)
          --limit N       判定する件数の上限（試運転用）
          環境変数 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN が必要
  serve   ビューワの API をローカル専用（127.0.0.1）で配信する。画面は dev サーバーの /admin/event-detect が /__event-detect 経由で呼ぶ
          bun --hot の子プロセスで動き、ソースを書き換えると同じプロセス・同じポートのままハンドラだけ差し替わる（データは次のリクエストで読み直す。再読み込みのたびに listening 行が出る）
          prepare でデータ（posts.jsonl / meta.json / gold.json）を書き換えると、次のリクエストで読み直す（再起動は要らない）
          --port N       待ち受けポート (default: 15176)
Common: --dir PATH (default: .cache/event-detect) --origin URL (default: https://biccame-musume.com)`

/** リポジトリのルート */
const root = resolve(import.meta.dir, '../../../..')

/** bun run migrate と dev サーバーが使うローカル D1（--persist-to .wrangler/state）の SQLite */
export const LOCAL_D1_PATH =
  '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/62a34a811f0a7cc8f5790988a0da51e6e1467bf09e73ceef9a5576fb0d4ed81d.sqlite'

/** コマンドライン引数（実行ファイルとスクリプトを除いたもの）を読む。未知のオプションは parseArgs が例外にする */
export const parseCliArgs = (argv: readonly string[]) => {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      archive: { type: 'string', default: resolve(root, '.cache/list-timeline/year/posts.jsonl') },
      dir: { type: 'string', default: resolve(root, '.cache/event-detect') },
      origin: { type: 'string', default: 'https://biccame-musume.com' },
      pages: { type: 'boolean', default: false },
      'skip-posts': { type: 'boolean', default: false },
      'skip-gold': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      endpoint: { type: 'string', default: 'http://127.0.0.1:15175/api/admin/event-detect/decide' },
      models: { type: 'string', default: 'clef,clef-flash' },
      model: { type: 'string', default: 'clef' },
      negatives: { type: 'string', default: '200' },
      dropped: { type: 'string', default: '200' },
      concurrency: { type: 'string' },
      before: { type: 'string' },
      since: { type: 'string' },
      verify: { type: 'string' },
      'verify-threshold': { type: 'string', default: '0.7' },
      'eval-from': { type: 'string' },
      'eval-until': { type: 'string' },
      limit: { type: 'string' },
      port: { type: 'string', default: '15176' },
      'dry-run': { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
      'clef-threshold': { type: 'string', default: '0.7' },
      'all-years': { type: 'boolean', default: false },
      titles: { type: 'string', default: 'llm' },
      force: { type: 'boolean', default: false },
      report: { type: 'string' },
      fix: { type: 'boolean', default: false },
      'from-report': { type: 'string', multiple: true },
      'acsta-sql': { type: 'string' },
      db: { type: 'string', default: resolve(root, LOCAL_D1_PATH) },
      help: { type: 'boolean', default: false }
    }
  })
  const dir = resolve(values.dir)
  const paths = {
    posts: resolve(dir, 'posts.jsonl'),
    gold: resolve(dir, 'gold.json'),
    meta: resolve(dir, 'meta.json'),
    labels: resolve(dir, 'labels.json'),
    characters: resolve(root, 'workers/web/public/characters.json')
  }
  return { positionals, values, root, dir, paths }
}

export type CliArgs = ReturnType<typeof parseCliArgs>

export const pct = (part: number, whole: number) => (whole === 0 ? '-' : `${((part / whole) * 100).toFixed(1)}%`)

/** 1 以上の整数のオプション。未指定なら fallback */
export const positiveInteger = (name: string, raw: string | undefined, fallback: number) => {
  if (raw === undefined) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer: ${raw}`)
  return value
}

/**
 * --since（以上）と --before（未満）を epoch ミリ秒で返す。未指定の側は無限大。
 * 日時として読めない値は例外にする。validate が false なら検査せず NaN のまま返す（どの投稿も範囲に入らない）。
 */
export const parseTimeRange = (values: CliArgs['values'], validate = true): { since: number; before: number } => {
  const before = values.before ? Date.parse(values.before) : Number.POSITIVE_INFINITY
  const since = values.since ? Date.parse(values.since) : Number.NEGATIVE_INFINITY
  if (validate && (Number.isNaN(before) || Number.isNaN(since)))
    throw new Error('--before / --since must be ISO timestamps')
  return { since, before }
}

/** prepare 済みの投稿・正解データと characters.json を読み、分析する */
export const loadAnalysisContext = async (paths: CliArgs['paths']) => {
  const [posts, gold, accounts, storeNames] = await Promise.all([
    readPosts(paths.posts),
    readGold(paths.gold),
    readStoreAccounts(paths.characters),
    readStoreNames(paths.characters)
  ])
  const characterNames = [...storeNames.values()].map((names) => names[0])
  const analysis = analyze({ posts, events: gold.events, accounts, characterNames })
  return { posts, gold, accounts, storeNames, analysis }
}

/** --verify の指定から、Clef による再確認の設定を作る。指定が無ければ verify は undefined */
export const buildVerifyOptions = async ({ values, dir }: CliArgs) => {
  const parsedModel = ClefModelSchema.safeParse(values.verify)
  if (values.verify !== undefined && !parsedModel.success) throw new Error(`unknown --verify model: ${values.verify}`)
  const model = parsedModel.success ? parsedModel.data : undefined
  const threshold = Number(values['verify-threshold'])
  const verify = model
    ? {
        check: await clefVerifier({
          endpoint: values.endpoint,
          model,
          cacheDir: resolve(dir, 'verify', model, VERIFY_VERSION),
          concurrency: 6
        }),
        threshold
      }
    : undefined
  return { verify, model, threshold }
}

/** 進み具合の表示のうち、実際に呼んだ分（保存済みを除く）の速度と残り時間 */
export const formatProgressRate = (
  progress: { done: number; cached: number; total: number },
  started: number
): string => {
  const rate = (progress.done - progress.cached) / ((performance.now() - started) / 1000)
  const eta = rate > 0 ? Math.round((progress.total - progress.done) / rate / 60) : 0
  return `rate=${rate.toFixed(2)}/s eta=${eta}min`
}
