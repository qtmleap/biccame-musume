import {
  runEvalCommand,
  runPrepareCommand,
  runReportCommand,
  runServeCommand
} from './lib/event-detect/cli/analysis-commands'
import { type CliArgs, HELP_TEXT, parseCliArgs } from './lib/event-detect/cli/args'
import {
  runClefCommand,
  runEmulateCommand,
  runExtractCommand,
  runGapsCommand,
  runJudgeCommand,
  runSeedCommand
} from './lib/event-detect/cli/llm-commands'

// イベント検出ビューワ用のデータ準備と集計。X・本番の D1 には書き込まない（書くのは seed のローカル D1 だけ）。
//   prepare: list-timeline アーカイブを軽量 JSONL に変換し、公開 API から正解イベントを取得する
//   report : 機械フィルタの絞り込みの段階と取りこぼしを標準出力に出す
//   seed   : emulate のイベントのうち Clef の判定も通ったものを、ローカル D1（.wrangler/state）にイベントとして作る
// サブコマンドの実装は lib/event-detect/cli/ にある。

const COMMANDS = new Map<string, (args: CliArgs) => Promise<void>>([
  ['prepare', runPrepareCommand],
  ['report', runReportCommand],
  ['eval', runEvalCommand],
  ['judge', runJudgeCommand],
  ['extract', runExtractCommand],
  ['emulate', runEmulateCommand],
  ['gaps', runGapsCommand],
  ['clef', runClefCommand],
  ['seed', runSeedCommand],
  ['serve', runServeCommand]
])

const args = parseCliArgs(process.argv.slice(2))
const command = args.values.help || args.positionals.length !== 1 ? undefined : COMMANDS.get(args.positionals[0])

if (command) await command(args)
else console.log(HELP_TEXT)
