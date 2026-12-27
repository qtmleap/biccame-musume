import type { z } from 'zod'
import type { GapCategorySchema } from '../schema'
import type { TitleCategory } from '../seed-title'

// seed の規則: タイトルの命名（ルールベース）・カテゴリ（アクスタ）・配布数の範囲。

export type SeedCategory = z.infer<typeof GapCategorySchema>

/** タイトルの長さの目安。超えても切らず、レポートに載せて目視で確かめる */
export const TITLE_LIMIT = 40

/**
 * 配布物が分からなくなったとき（キャラ名・店舗名だけの item）の既定名。other だけは D1 に前例が無い。
 * acsta は D1 の正解データ（gold.json、442 件）の数で選んだ。タイトルがそれそのものの件数は アクリルスタンド 7 / アクスタ 0、
 * その語を含むタイトルは アクリルスタンド 12 / アクスタ 7 で、どちらでも アクリルスタンド が多い。
 */
export const DEFAULT_TITLES: Record<SeedCategory, string> = {
  limited_card: '限定名刺',
  regular_card: '通常名刺',
  ackey: 'アクキー',
  acsta: 'アクリルスタンド',
  other: 'グッズ'
}

/** アクスタ（アクリルスタンド）の題。NFKC で正規化した後の題に当てる */
const ACSTA_WORDS = /アクスタ|アクリルスタンド/
/** アクキー（アクリルキーホルダー）の題。アクスタと一緒の題（「アクスタ+アクキーセット」）はアクスタにしない */
const ACKEY_WORDS = /アクキー|キーホルダー/

/**
 * 題で決める acsta の判定。LLM の抽出と Clef の質問にはアクスタの選択肢が無い（変えると判定のキャッシュが使えなくなる）ので、
 * アクスタは other のうち題がアクスタのものを、後から acsta に付け替える。
 *  convert=other で題がアクスタ（アクキーを含まない）→ acsta にする /
 *  keep_ackey=題がアクスタだがアクキーも含む（other のまま）/ keep_category=題がアクスタだが ackey・limited_card・regular_card（そのまま）/
 *  none=題がアクスタではない、または既に acsta
 */
export type AcstaVerdict = 'convert' | 'keep_ackey' | 'keep_category' | 'none'

export const judgeAcsta = (title: string, category: string): AcstaVerdict => {
  const text = title.normalize('NFKC')
  if (!ACSTA_WORDS.test(text) || category === 'acsta') return 'none'
  if (category !== 'other') return 'keep_category'
  return ACKEY_WORDS.test(text) ? 'keep_ackey' : 'convert'
}

/** イベントのカテゴリ。題がアクスタの other は acsta にする（judgeAcsta） */
export const categoryOf = (title: string, category: SeedCategory): SeedCategory =>
  judgeAcsta(title, category) === 'convert' ? 'acsta' : category

/**
 * D1 の同名のタイトルとの種別の照合で、acsta と other は同じとみなす。本番の D1 はまだ other のままなので、
 * LLM の category（other）と D1 の category（other）が一致すれば同じ企画として扱う。
 */
export const sameKind = (category: string) => (category === 'acsta' ? 'other' : category)

/** 命名に渡すカテゴリ。命名の指示には acsta が無い（アクスタは other の基準に入っている）ので other で渡す */
export const promptCategory = (category: SeedCategory): TitleCategory => (category === 'acsta' ? 'other' : category)

/** 配布物が分からなくなったときの既定名のうち、D1 に前例が無い汎用名（other の既定名だけ） */
export const GENERIC_TITLES: readonly string[] = [DEFAULT_TITLES.other]

/**
 * 表記の揺れの寄せ先。d1From / d1To は D1 の正解データ（gold.json、442 件）でタイトルがその形そのものだった件数。
 * source が d1 の行は、d1To が d1From より多く（多数派に寄せる）、2 件以上ある形だけを入れる。
 * 入れなかった季節: クリスマス（限定名刺 2 / 名刺 0）、秋・冬・お正月（どちらも 0）は多数派が無い。
 * 春（0 / 1）・ホワイトデー（0 / 1）・正月（0 / 2。「お正月限定名刺」まで「お正月名刺」に変えてしまう）は根拠が薄い。
 * source が instruction の行は依頼で指定された寄せ方。D1 には「名刺」そのもののタイトルが無い（新名刺 1 / 名刺 0）。
 */
export const TITLE_REWRITES: readonly {
  from: string
  to: string
  source: 'd1' | 'instruction'
  d1From: number
  d1To: number
}[] = [
  { from: 'バレンタイン限定名刺', to: 'バレンタイン名刺', source: 'd1', d1From: 5, d1To: 11 },
  { from: '夏限定名刺', to: '夏名刺', source: 'd1', d1From: 2, d1To: 6 },
  { from: 'ハロウィン限定名刺', to: 'ハロウィン名刺', source: 'd1', d1From: 1, d1To: 3 },
  { from: '新年限定名刺', to: '新年名刺', source: 'd1', d1From: 1, d1To: 4 },
  { from: '新しい名刺', to: '名刺', source: 'instruction', d1From: 0, d1To: 0 },
  { from: '新名刺', to: '名刺', source: 'instruction', d1From: 1, d1To: 0 }
]

/** 開始月（1〜12）→ 季節。12〜2 月は冬 */
const SEASONS = ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬'] as const

/** item にこれらがあれば、開始月から季節を補わない（行事の名前のほうが具体的） */
const EVENT_WORDS = /ハロウィン|クリスマス|バレンタイン|お正月|正月|新年/

/**
 * 通常名刺（常設の名刺）を指すだけの item。「ビッカメ娘11周年記念名刺」のように記念名や季節が付くものは、
 * LLM が regular_card と分類していても名前を残す（通常名刺にすると配布物の区別が消える）。
 */
const PLAIN_CARD = /^(?:新しい|新)?(?:通常|通年)?名刺\s?(?:新デザイン|リニューアル)?$/

/** 取り除いた語の前後に残る接続の語・記号（「柏たんの〜」「A＆B」の「の」「&」「と」など） */
const CONNECTORS = 'のと&・、,'
const MARK = '\u0000'
const LEFTOVER = new RegExp(`^[${CONNECTORS}\\s]*$`)
/** 取り除いた語が「A と B」「A・B」のように並んでいたら 1 つにまとめる */
const MARK_RUN = new RegExp(`${MARK}(?:[${CONNECTORS}\\s]*${MARK})+`, 'g')
/** 取り除いた語の直前の「with」（「美味しいもの食べ隊withパソ館たん」の with） */
const WITH_BEFORE_MARK = new RegExp(`with\\s*(?=${MARK})`, 'giu')
/** 取り除いた語の直後の「の」「との」「&」など。「と」は、後ろが平仮名のとき（「とっておき」）は語の一部なので残す */
const MARK_TAIL = new RegExp(`${MARK}(?:\\s*(?:との|[の&・、,])\\s*|\\s*と(?![\\p{Script=Hiragana}])\\s*)?`, 'gu')
/** 取り除いた語が末尾にあるとき、その直前の「の」「と」「&」など（「ドレス姿の柏たん」の「の」） */
const CONNECTORS_BEFORE_END_MARK = new RegExp(`[${CONNECTORS}\\s]+${MARK}$`)

/**
 * characters.json に無い「〜たん」。語の頭（先頭か、空白・括弧・「の」「と」「&」の直後）から始まる、
 * 漢字・カタカナ・英字のどれか 1 種類だけの短い並びに限る。
 * 前の語（「記念名刺新西たん」の「記念名刺」）を巻き込まないよう、語の途中から始まるものは対象にしない。
 */
export const GENERIC_NAME =
  /(?<=^|[\s()「『&・、,のと])(?:[\p{Script=Han}々]{1,4}|[\p{Script=Katakana}ー]{1,10}|[A-Za-z]{1,10})たん/gu

/** キャラクター名・店舗名の一覧。ビックカメラ（会社名）は「ビックカメラギフトカード」など D1 のタイトルにあるので除く */
const GENERIC_TERMS = new Set(['ビックカメラ'])

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * characters.json の店舗キー → [キャラクター名, 店舗の短い名前?]（readStoreNames）から、タイトルから取り除く語を作る。
 * キャラクター名（「柏たん」「Airたん」…）と店舗の短い名前（「柏店」「千葉駅前店」…）。
 */
export const seedNameTerms = (storeNames: ReadonlyMap<string, readonly string[]>) => {
  const terms = [...storeNames.values()].flat().map((name) => name.normalize('NFKC').trim())
  return [...new Set(terms)].filter((name) => name.length >= 2 && !GENERIC_TERMS.has(name))
}

/**
 * 語の一覧から、取り除く正規表現を作る。長い語を先に試す。「ビックカメラ」＋店舗名は店舗名ごと取り除く。
 * 「Airたん」のような英字＋たんは、英字の部分（Air）だけでも取り除く（前後が英字のときは別の語なので除く）。
 */
const nameRegExp = (terms: readonly string[]) => {
  const names = [...new Set(terms.map((term) => term.normalize('NFKC').trim()))]
    .filter((name) => name.length >= 2)
    .sort((a, b) => b.length - a.length)
  const latin = names.flatMap((name) => {
    const match = /^([A-Za-z]+)たん$/.exec(name)
    return match ? [`(?<![A-Za-z])${match[1]}(?![A-Za-z])`] : []
  })
  const alternatives = [...names.map(escapeRegExp), ...latin]
  // 空の一覧は何にも一致しない正規表現にする（空の選択肢は全位置に一致してしまう）
  return new RegExp(alternatives.length === 0 ? '(?!)' : `(?:ビックカメラ\\s*)?(?:${alternatives.join('|')})`, 'g')
}

export type TitleExplanation = {
  title: string
  /** characters.json に無いまま一般則（〜たん）で取り除いた語。目視で確かめるために残す */
  generic: string[]
}

/**
 * LLM の item を、D1 のタイトルの規範（配布物の種類＋季節・記念名。キャラ名・店舗名は入れない）に直す。
 *  1. NFKC 正規化して前後の空白を除く
 *  2. キャラ名・店舗名を取り除く（「ビッカメ娘」は D1 のタイトルに頻出するので残す）。残った「の」「&」「と」は落とす
 *  3. 表記の揺れを TITLE_REWRITES で寄せる（元の表記は尊重し、D1 に実在する形にだけ寄せる）
 *  4. regular_card の名刺は「通常名刺」、item が単に「名刺」の limited_card は開始月から季節を補う
 * 取り除いた結果が空になるときはカテゴリ別の既定名にする。
 */
export const explainTitle = (
  item: string,
  category: SeedCategory,
  startDate: string,
  names: readonly string[]
): TitleExplanation => {
  const text = item.normalize('NFKC').trim()
  const listed = text.replace(nameRegExp(names), MARK)
  const generic: string[] = []
  const marked = listed.replace(GENERIC_NAME, (hit) => {
    generic.push(hit)
    return MARK
  })
  const stripped = marked.includes(MARK)
    ? marked
        .replace(MARK_RUN, MARK)
        .replace(WITH_BEFORE_MARK, '')
        .replace(CONNECTORS_BEFORE_END_MARK, MARK)
        .replace(MARK_TAIL, '')
        .replace(/\(\s*\)|「\s*」|『\s*』/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    : marked.replace(/\s+/g, ' ').trim()
  if (LEFTOVER.test(stripped)) return { title: DEFAULT_TITLES[category], generic }
  const rewritten = TITLE_REWRITES.reduce((current, rule) => current.replaceAll(rule.from, rule.to), stripped)
  if (category === 'regular_card' && PLAIN_CARD.test(rewritten)) return { title: DEFAULT_TITLES.regular_card, generic }
  if (category === 'limited_card' && rewritten === '名刺' && !EVENT_WORDS.test(text)) {
    const season = SEASONS[Number(startDate.slice(5, 7)) - 1]
    return { title: season === undefined ? rewritten : `${season}名刺`, generic }
  }
  return { title: rewritten, generic }
}

/** explainTitle の題だけ。startDate は YYYY-MM-DD（JST） */
export const eventTitle = (
  item: string,
  category: SeedCategory,
  startDate: string,
  characterNames: readonly string[]
) => explainTitle(item, category, startDate, characterNames).title

/**
 * 配布数（quantity）として使う最小値。これ未満は limited_quantity にも先着の条件にも使わず、配布条件は everyone にする。
 * 根拠: D1（gold.json）の first_come の最小は 30、limited_quantity が 1 のイベントは 1 件だけ。
 * LLM の quantity=1 は「おひとり様1枚」を総数と読み違えたものが多い（2023 年以降の 239 件中 61 件が 1）。
 */
export const MIN_LIMITED_QUANTITY = 10

/**
 * 配布数（quantity）として使う最大値。これを超えるものは limited_quantity にも先着の条件にも使わず、配布条件は everyone にする。
 * 根拠: 人が確認した D1（gold.json）の limited_quantity の最大は 200。名刺以外の配布物（うちわ・チョコレート）や店舗全体の総数を
 * 読み違えることがあり、自動作成分には 3000〜7000 のような値がある。
 */
export const MAX_LIMITED_QUANTITY = 1000

/** 配布数を使えるか。MIN_LIMITED_QUANTITY 以上 MAX_LIMITED_QUANTITY 以下（両端を含む） */
export const usableQuantity = (quantity: number) => quantity >= MIN_LIMITED_QUANTITY && quantity <= MAX_LIMITED_QUANTITY
