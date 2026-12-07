import type { DetectPost } from './post'

/**
 * 配布イベントの投稿に現れる語。LLM に渡す前の機械的な絞り込みに使う。
 *
 * D1 の参考 URL が指す投稿（アーカイブに含まれる 427 件）を取りこぼさず、通過件数を
 * 増やす語を足さない方針で選んだ。425 件を拾い、残り 2 件は本文に手掛かりが無い投稿（訂正の一言・画像つきの予告）。
 * 「プレゼント」「限定」「税込」は正解を 1 件も増やさずに、除外語の判定後の通過件数だけを
 * 1 語につき 585〜6,964 件増やすため入れていない（2026-10-09 時点の全履歴アーカイブ 124.7 万件）。
 * 「ビッ旅」「擬人化記念日」は足しても通過が同一文面で 44 件・220 件しか増えず、正解を増やす。
 * 「爆誕」は同一文面で 1,590 件増えるのに正解が増えないので入れない（救済語としてだけ使う）。
 * 「完売」「品切れ」は単独で拾う正解が無いので外した（完売の報告は景品語でも拾える）。
 */
export const KEYWORD_GROUPS = {
  item: [
    '名刺',
    'アクキー',
    'アクリルキーホルダー',
    'アクスタ',
    'アクリルスタンド',
    'アクリルコースター',
    '缶バッジ',
    '缶バッチ',
    'ステッカー',
    'ポストカード',
    'ギフトカード',
    'ノベルティ',
    '千社札',
    'マグネット'
  ],
  give: ['配布', '配り', 'お渡し', 'もらえる', '貰える', 'ゲット', '先着', '整理券'],
  condition: ['円以上', 'ご提示'],
  end: ['終了', '完配', '無くなり', 'なくなり'],
  start: ['開始', 'スタート', '予告', '企画', 'イベント', 'ビッ旅', '擬人化記念日']
} as const

export type KeywordGroup = keyof typeof KEYWORD_GROUPS

export type KeywordHit = { keyword: string; group: KeywordGroup }

export const KEYWORDS: readonly KeywordHit[] = Object.entries(KEYWORD_GROUPS).flatMap(([group, keywords]) =>
  keywords.map((keyword) => ({ keyword, group: toGroup(group) }))
)

function toGroup(value: string): KeywordGroup {
  if (value === 'item' || value === 'give' || value === 'condition' || value === 'end' || value === 'start')
    return value
  throw new Error(`Unknown keyword group: ${value}`)
}

/**
 * キーワードを含んでいても、ビッカメ娘と関係ない投稿に現れる語（逆方向のフィルタ）。
 * 商品の販売・トレカ・家電売場・メーカーの販促など、店舗アカウントが日常的に投稿する話題。
 *
 * D1 に登録済みのイベントは直近 1 年ぶん揃っている前提で、キーワードを通過したのに
 * 近くに D1 のイベントが無い投稿と、通過投稿に偏って現れる語から選んだ。正解 425 件を 1 件も落とさず、
 * 通過投稿 96,963 件のうち 49,084 件を除く（2026-10-09 時点の全履歴アーカイブ 124.7 万件）。
 * 「フェア」「抽選」はビッカメ娘のイベントでも使われるので、RESCUE_KEYWORDS と組み合わせて使う。
 */
export const EXCLUDE_GROUPS = {
  sales: [
    '発売',
    '予約',
    '受付',
    '抽選販売',
    '先着販売',
    '先着券',
    '当選',
    '入荷',
    '販売中',
    '価格',
    '製品',
    '新製品',
    '新商品',
    '対象商品',
    'おすすめ商品',
    'お品切れ',
    '品切れ',
    'ご本人様',
    '査定',
    '買取',
    'ご成約',
    '売場',
    '営業は終了',
    '巡回終了'
  ],
  games: [
    'カードゲーム',
    'ポケモン',
    'ポケカ',
    'デッキ',
    '拡張パック',
    'ブースター',
    'MEGA',
    'ワンピースカード',
    '遊戯王',
    'Switch',
    'Nintendo',
    '任天堂',
    'ソフト',
    'ゲーミング',
    'eスポーツ',
    '大会'
  ],
  appliances: [
    '家電',
    'スマホ',
    'iPhone',
    'PC',
    'ドライヤー',
    'イヤホン',
    'コーナー',
    'リフォーム',
    '携帯',
    '格安SIM',
    'MNP',
    '相談',
    '取り扱い',
    '取扱い',
    'サービス',
    '中古',
    '時計'
  ],
  promotion: [
    '体験会',
    '体験イベント',
    'お試し',
    '試聴',
    '実演',
    '試食',
    '試飲',
    '試着',
    '試遊',
    '試乗',
    '体感',
    'セミナー',
    'ワークショップ',
    '相談会',
    'メーカー',
    'セール',
    'お買い得',
    '特価',
    'キャッシュバック',
    '還元',
    'クーポン',
    'キャンペーン',
    'タイアップ',
    '抽選',
    'ガラポン',
    '景品',
    '無料',
    '週末',
    'フェア',
    'グッズ',
    'POPUP',
    '撮影会',
    '撮影イベント',
    'グリーティング',
    'サイン会',
    'シール交換会',
    '参加券',
    '参加チケット',
    'ガンプラ',
    'フィギュア',
    'うちわ',
    'チラシ',
    'カレンダー',
    'カタログ',
    'パンフレット',
    'お子様',
    '夏休み',
    '買得',
    'フライデー',
    'BLACKFRIDAY',
    'ポップコーン',
    '駄菓子',
    'おかしつめほうだい',
    'おかし詰め放題',
    'コンテスト',
    'アンケート',
    'スタンディパネル',
    '館内放送',
    '館内ナレーション',
    'イベントスペース',
    'イベント会場',
    'イベントブース',
    'ビックのイベント情報'
  ]
} as const

export type ExcludeGroup = keyof typeof EXCLUDE_GROUPS

export type ExcludeHit = { keyword: string; group: ExcludeGroup }

export const EXCLUDE_KEYWORDS: readonly ExcludeHit[] = Object.entries(EXCLUDE_GROUPS).flatMap(([group, keywords]) =>
  keywords.map((keyword) => ({ keyword, group: toExcludeGroup(group) }))
)

function toExcludeGroup(value: string): ExcludeGroup {
  if (value === 'sales' || value === 'games' || value === 'appliances' || value === 'promotion') return value
  throw new Error(`Unknown exclude group: ${value}`)
}

/**
 * ビッカメ娘の企画・ノベルティに固有の語。これを含む投稿は除外語があっても除外しない。
 * このほかにキャラクター名（○○たん）も救済語として扱う（buildRescueTerms）。
 * アクスタ・アクキー・缶バッジ・ノベルティ等の一般的な物販・販促語は他IPやメーカー販促の
 * 誤通過を大量に招くため救済語に入れない。
 */
export const RESCUE_KEYWORDS = [
  'ビッカメ娘',
  'ビッ旅',
  // キャラクターの誕生記念（爆誕記念ポストカード・爆誕祭など）。2016〜2023 年の投稿で除外語に落ちていた（この語だけで残るのは 98 件、うち 81 件が 2018 年）
  '爆誕',
  // キャラ名を省略した「擬人化○周年」告知（キャンペーン等の除外語と共起しうる）を保護する
  '擬人化',
  // アキバたんの月替わり配布物。セール告知と同じ投稿に書かれることがある
  'ポストカードカレンダー',
  '名刺'
] as const

/**
 * 除外理由。判定はこの並び順で行い、最初に当たった理由だけを返す。
 * - retweet: 他人の告知を拡散しただけで、その店舗のイベントではない
 * - reply_to_other: 他アカウントへの返信。自分の告知への追記（自己リプライ）は残す
 * - non_store_account: 店舗アカウント以外の投稿（リストに入っている個人アカウント）
 * - no_keyword: 配布に関わる語を含まない
 * - excluded_keyword: 除外語を含み、救済語（ビッカメ娘固有の語・キャラ名）を含まない
 */
export const DROP_REASONS = [
  'retweet',
  'reply_to_other',
  'non_store_account',
  'no_keyword',
  'excluded_keyword'
] as const

export type DropReason = (typeof DROP_REASONS)[number]

/**
 * 比較用に本文を正規化する。全角英数と半角カナを NFKC で揃え、URL と空白を除く。
 */
export const normalizeText = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, '')

/**
 * 正規化済みの本文に含まれる語を返す。disabled に含まれる語は数えない。
 */
export const matchKeywords = (normalized: string, disabled: ReadonlySet<string> = new Set()): KeywordHit[] =>
  KEYWORDS.filter((hit) => !disabled.has(hit.keyword) && normalized.includes(hit.keyword))

/**
 * 正規化済みの本文に含まれる除外語を返す。disabled に含まれる語は数えない。
 */
export const matchExcludes = (normalized: string, disabled: ReadonlySet<string> = new Set()): ExcludeHit[] =>
  EXCLUDE_KEYWORDS.filter((hit) => !disabled.has(hit.keyword) && normalized.includes(hit.keyword))

/**
 * 救済語の一覧。キャラクター名は「○○たん」のものだけを使う（「ビックカメラ」「ナイセン」などは除く）。
 */
export const buildRescueTerms = (characterNames: readonly string[]): string[] => [
  ...new Set([
    ...RESCUE_KEYWORDS,
    ...characterNames.map(normalizeText).filter((name) => name.endsWith('たん') && name.length >= 3)
  ])
]

/**
 * 日付や当日・翌日を示す表現。告知・開始・終了の投稿はほぼ必ず日付を伴う。
 */
const DATE_PATTERN = /\d{1,2}\/\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}日\(|本日|明日|今日|最終日/

export const hasDateExpression = (normalized: string): boolean => DATE_PATTERN.test(normalized)

/**
 * 景品・配布方法（または購入条件）・日付が揃った投稿。登録漏れ候補の抽出に使う。
 */
export const isStrongSignal = (hits: readonly KeywordHit[], normalized: string): boolean =>
  hits.some((hit) => hit.group === 'item') &&
  hits.some((hit) => hit.group === 'give' || hit.group === 'condition') &&
  hasDateExpression(normalized)

/**
 * 語の判定より前に決まる除外理由。storeAccounts は小文字の screen_name。
 */
export const structuralDropReason = (
  post: Pick<DetectPost, 'kind' | 'screenName' | 'replyTo'>,
  storeAccounts: ReadonlySet<string>
): Exclude<DropReason, 'no_keyword' | 'excluded_keyword'> | undefined => {
  if (post.kind === 'retweet') return 'retweet'
  if (post.replyTo && post.replyTo.screenName.toLowerCase() !== post.screenName.toLowerCase()) return 'reply_to_other'
  if (!storeAccounts.has(post.screenName.toLowerCase())) return 'non_store_account'
  return undefined
}

export type Verdict = {
  /** 除外理由。通過した場合は undefined */
  reason: DropReason | undefined
  hits: KeywordHit[]
  /** 構造で落ちていない投稿だけ数える */
  excludeHits: ExcludeHit[]
  rescueHits: string[]
  /** 強シグナル。除外語の判定より前（キーワードを通過した時点）で決める */
  strong: boolean
}

export type ClassifyOptions = {
  storeAccounts: ReadonlySet<string>
  /** buildRescueTerms の結果 */
  rescueTerms: readonly string[]
  disabled?: ReadonlySet<string>
  disabledExcludes?: ReadonlySet<string>
}

/** 「コラボ名刺はございません」等の打ち消し表現は景品・救済語として扱わない。 */
const NEGATED_CARD_PATTERN = /(?:コラボ)?名刺(?:の配布)?(?:は|が)(?:ございません|ありません)/g

/** ハッシュタグのみに現れる汎用語（#イベント 等）を本文語と区別する。 */
const HASHTAG_PATTERN = /[#＃]\S+/g

/** 日常会話でも頻出するため単独では通過根拠にしない配布語。 */
const WEAK_GIVE_KEYWORDS: ReadonlySet<string> = new Set(['ゲット', '貰える', 'もらえる'])

/** 除外語があっても単独で救済根拠になるビッカメ娘イベント固有語。 */
const STRONG_RESCUE_TERMS: ReadonlySet<string> = new Set(['擬人化', 'ビッ旅', '爆誕', '名刺'])

const stripNegatedCardMentions = (normalized: string): string => normalized.replace(NEGATED_CARD_PATTERN, '')

/**
 * 開始・終了の汎用語（イベント・開始・終了等）や日常語（ゲット・貰える等）だけでは配布イベントの手掛かりにならない。
 * 配布物・明確な配布方法・購入条件、または本文（ハッシュタグ外）に語を伴う救済語があるときだけ通過対象にする。
 */
const hasActionableHit = (
  hits: readonly KeywordHit[],
  rescueHits: readonly string[],
  hasBodyKeyword: boolean
): boolean =>
  hits.some(
    (hit) =>
      hit.group === 'item' ||
      hit.group === 'condition' ||
      (hit.group === 'give' && !WEAK_GIVE_KEYWORDS.has(hit.keyword))
  ) ||
  (rescueHits.length > 0 && hasBodyKeyword)

/**
 * 除外語がある投稿を救済できるか。キャラ名や「ビッカメ娘」だけの言及で通常商材（予約・相談会・アンケート等）を
 * 救済しないよう、配布物・配布方法・購入条件・イベント固有救済語のいずれかが揃ったときだけ救済する。
 */
const canRescueFromExclude = (hits: readonly KeywordHit[], rescueHits: readonly string[]): boolean =>
  rescueHits.length > 0 &&
  (hits.some((hit) => hit.group === 'item' || hit.group === 'give' || hit.group === 'condition') ||
    rescueHits.some((term) => STRONG_RESCUE_TERMS.has(term)))

/**
 * 1 件の投稿を判定する。
 */
export const classifyPost = (
  post: Pick<DetectPost, 'kind' | 'screenName' | 'replyTo' | 'text'>,
  options: ClassifyOptions
): Verdict => {
  const normalized = stripNegatedCardMentions(normalizeText(post.text))
  const hits = matchKeywords(normalized, options.disabled)
  const structural = structuralDropReason(post, options.storeAccounts)
  if (structural) return { reason: structural, hits, excludeHits: [], rescueHits: [], strong: false }
  const excludeHits = matchExcludes(normalized, options.disabledExcludes)
  const rescueHits = options.rescueTerms.filter((term) => normalized.includes(term))
  const bodyWithoutTags = stripNegatedCardMentions(normalizeText(post.text.replace(HASHTAG_PATTERN, ' ')))
  const hasBodyKeyword = matchKeywords(bodyWithoutTags, options.disabled).length > 0
  const strong = hits.length > 0 && isStrongSignal(hits, normalized)
  const reason =
    hits.length === 0
      ? 'no_keyword'
      : excludeHits.length > 0 && !canRescueFromExclude(hits, rescueHits)
        ? 'excluded_keyword'
        : !hasActionableHit(hits, rescueHits, hasBodyKeyword)
          ? 'no_keyword'
          : undefined
  return { reason, hits, excludeHits, rescueHits, strong }
}

/**
 * 同じ文面の投稿をまとめるためのキー。複数店舗が同じ告知を同時に投稿する場合や、
 * 同じ店舗が同じ告知を繰り返す場合に一致する。LLM の呼び出しはこの単位で 1 回にできる。
 */
export const dedupKey = (text: string): string => normalizeText(text)
