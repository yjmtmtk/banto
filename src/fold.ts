/**
 * Brings the ways to write the same into one form, so that a search finds a name however somebody typed it: ﾔﾏﾀﾞ, やまだ and ヤマダ, 山田 商店 and 山田商店,
 * 渡邊 and 渡辺, Ｃafé and cafe. Only what a rule can say for certain is evened out. Whether two companies are the same one is for whoever looks at them.
 *
 * Except at its ends, a piece of a text comes out as a piece of what the whole text comes out as. So whatever a search found by the letters as they stand,
 * it finds this way too, and nothing here may look at more than the characters right beside a space.
 *
 * After a change here, raise FOLDED. Then every workspace makes its folded texts anew when it is opened.
 */
export const FOLDED = 1;

/**
 * Forms of the same character, the usual one first: old forms and those found in names. From the lists of kanji for general use and for names (Unicode's
 * kJoyoKanji and kJinmeiyoKanji) and the usual lists of old forms.
 */
const KANJI =
  "辺邊邉 斉齊斎齋 崎﨑碕嵜 高髙 島嶋嶌 浜濱濵 富冨 吉𠮷 淵渕渊 柳栁 桑桒 館舘 梅楳 桧檜 兎兔莵菟 亀龜 鉄鐵銕鐡 鶴靏靎 " +
  "剣劍劔釼 昇曻 国國圀 秋穐 熙煕凞 船舩 鴎鷗 裏裡 略畧 群羣 土圡 彦彥 清淸 青靑 郎郞 教敎 栃杤 柏栢 芦蘆 刃刄 蔵藏 恵惠 " +
  "角⻆ 閒間 隣鄰 滝瀧 坂阪 蔣蒋 噓嘘 蟬蝉 繡繍 醬醤 麴麹 俠侠 頰頬 摑掴 瀆涜 潑溌 顚顛 祷禱 礼禮 桝枡 舎舍 罇樽 槌鎚 " +
  "蝋蠟 莱萊 竜龍 賎賤 荊荆 茎莖 穎頴 諫諌 祇祗 乗乘 亙亘 亜亞 仏佛 来來 伝傳 偽僞 価價 倹儉 児兒 涼凉 凛凜 剰剩 勲勳 " +
  "巻卷 即卽 単單 厳嚴 圏圈 円圓 団團 野埜 増增 塁壘 壊壞 壮壯 寿壽 奥奧 奨奬 嬢孃 寝寢 実實 寛寬 将將 専專 堯尭 峰峯 " +
  "峡峽 巖巌 巣巢 帯帶 広廣 庁廳 弾彈 弥彌 従從 徴徵 徳德 恒恆 悪惡 慎愼 応應 懐懷 戦戰 戯戲 払拂 抜拔 拝拜 掲揭 揺搖 " +
  "捜搜 撃擊 摂攝 収收 叙敍 晄晃 晩晚 昼晝 暦曆 暁曉 曽曾 条條 栄榮 槇槙 楽樂 様樣 横橫 検檢 桜櫻 歩步 歴歷 毎每 気氣 " +
  "渉涉 涙淚 浄淨 渇渴 温溫 滞滯 渋澁 湿濕 瀬瀨 灯燈 焼燒 争爭 為爲 状狀 狭狹 獣獸 畳疊 痩瘦 杯盃 盗盜 尽盡 真眞 砕碎 " +
  "秘祕 禰祢 祿禄 禅禪 稲稻 穂穗 穰穣 粋粹 緑綠 緒緖 縁緣 県縣 縦縱 繊纖 聴聽 臓臟 与與 荘莊 萠萌 万萬 園薗 薫薰 芸藝 " +
  "薬藥 虚虛 衛衞 装裝 覧覽 謡謠 譲讓 売賣 頼賴 転轉 遙遥 酔醉 醸釀 録錄 錬鍊 鎮鎭 鋳鑄 陥陷 険險 雑雜 静靜 顕顯 翻飜 " +
  "駆駈驅 騒騷 験驗 髪髮 鶏鷄 黄黃 黒黑 黙默 剝剥 𠮟叱 塡填 囲圍 壱壹 駅驛 仮假 会會 覚覺 歓歡 拠據 挟挾 区區 径徑 渓溪 " +
  "軽輕 権權 蚕蠶 残殘 釈釋 壌壤 髄髓 声聲 窃竊 浅淺 銭錢 挿插 属屬 対對 択擇 断斷 痴癡 勅敕 党黨 闘鬪 届屆 脳腦 廃廢 " +
  "発發 蛮蠻 弁瓣辯辨 宝寶 没沒 満滿 余餘 乱亂 両兩 霊靈 炉爐 湾灣 医醫 飲飮 営營 欧歐 絵繪 拡擴 学學 缶罐 勧勸 観觀 帰歸 " +
  "犠犧 挙擧 経經 継繼 欠缺 鉱鑛 剤劑 参參 惨慘 糸絲 辞辭 粛肅 証證 触觸 図圖 枢樞 潜潛 双雙 続續 体體 台臺 沢澤 胆膽 " +
  "虫蟲 点點 独獨 弐貳 覇霸 変變 豊豐 誉譽 猟獵 励勵 齢齡 労勞 圧壓 隠隱 塩鹽 殴毆 穏穩 画畫 殻殼 岳嶽 関關 顔顏 旧舊 " +
  "蛍螢 献獻 効效 号號 済濟 冊册 桟棧 賛贊 歯齒 写寫 処處 称稱 縄繩 嘱囑 随隨 数數 践踐 総總 堕墮 担擔 遅遲 逓遞 当當 " +
  "読讀 悩惱 麦麥 並竝 舗舖 褒襃 訳譯 予豫 隷隸 恋戀 楼樓 鯵鰺 鴬鶯 蛎蠣 撹攪 竃竈 潅灌 頚頸 砿礦 蕊蘂 靭靱 壷壺 砺礪 " +
  "梼檮 涛濤 迩邇 蝿蠅 侭儘 薮藪 篭籠 麸麩 騨驒 併倂 内內 冴冱 姫姬 婿壻 尚尙 悦悅 戸戶 戻戾 晋晉 概槪 瑶瑤 瓶甁 産產 " +
  "研硏 税稅 聡聰 脱脫 艶艷 郷鄕 鋭銳 餅餠 告吿 屡屢 呉吳 回囘 妊姙 娯娛 強强 携攜 歳歲 粘黏 糾糺 絶絕 説說 鎌鐮 閲閱 " +
  "麺麵 ";

const FORMS = new Map<string, string>();
for (const group of KANJI.trim().split(" ")) {
  const [usual, ...others] = group;
  for (const other of others) FORMS.set(other, usual!);
}
const small = "ぁぃぅぇぉっゃゅょゎゕゖゐゑ";
const large = "あいうえおつやゆよわかけいえ";
const hiragana = (code: number) => { const char = String.fromCharCode(code); const at = small.indexOf(char); return at < 0 ? char : large[at]!; };
for (let code = 0x3041; code <= 0x3096; code++) {
  const plain = hiragana(code);
  if (plain !== String.fromCharCode(code)) FORMS.set(String.fromCharCode(code), plain);
  FORMS.set(String.fromCharCode(code + 0x60), plain);
}
const each = (chars: string, to: string) => { for (const char of chars) FORMS.set(char, to); };
each("‐‑‒–—―−", "-");
each("〜", "~");
each("‘’‚‛ʼ′", "'");
each("“”„‟″", '"');
each("ø", "o"), each("ł", "l"), each("đð", "d"), each("ı", "i"), each("ς", "σ");
FORMS.set("ß", "ss"), FORMS.set("æ", "ae"), FORMS.set("œ", "oe"), FORMS.set("þ", "th");
// Between the parts of a name some write a dot and some do not. The rest is not seen at all: which drawing of a character is meant, where a line may break.
each("・゠\u00ad\u200b\u200c\u2060\ufeff\ufe00\ufe01\ufe02\ufe03\ufe04\ufe05\ufe06\ufe07\ufe08\ufe09\ufe0a\ufe0b\ufe0c\ufe0d\ufe0e\ufe0f", "");
const OTHERS = new RegExp(`[${[...FORMS.keys()].join("")}]|[\\u{e0100}-\\u{e01ef}]`, "gu");

const ACCENTS = /([\p{Script=Latin}\p{Script=Greek}])\p{Mn}+/gu;
const ACCENTED = /[\u00c0-\u024f\u0300-\u03ff\u1e00-\u1fff]/;
/** Characters of scripts that write words without spaces between them. */
const CLOSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
const ASCII = /^[\x00-\x7f]*$/;

/** What lower() of SQLite makes of a text. */
export const lower = (text: string) => text.replace(/[A-Z]+/g, (found) => found.toLowerCase());

export function fold(text: string): string {
  if (ASCII.test(text)) return lower(text);
  let out = text.replaceAll("゛", "\u3099").replaceAll("゜", "\u309a").normalize("NFKC").toLowerCase();
  if (ACCENTED.test(out)) out = out.normalize("NFD").replace(ACCENTS, "$1").normalize("NFC");
  out = out.replace(OTHERS, (char) => FORMS.get(char) ?? "");
  // The pair of a character beyond the first 65,536 is looked at as a whole.
  return out.includes(" ") ? out.replace(/ +/g, (spaces, at: number) => (CLOSE.test(before(out, at)) || CLOSE.test(String.fromCodePoint(out.codePointAt(at + spaces.length) ?? 32)) ? "" : spaces)) : out;
}
const before = (text: string, at: number) => (/[\udc00-\udfff]/.test(text[at - 1] ?? "") ? text.slice(at - 2, at) : (text[at - 1] ?? " "));

/** What a search looks for. Spaces around it are a slip of whoever typed it. */
export const needleOf = (search: string): string => fold(search).trim() || lower(search);

// ---- Numbers written with something in between ----

/** Digits, with what stands between those of a phone number or a postal code, or does not. */
const PARTED = /\d[\d\-() .+ー]*\d/g;
/** So many digits are a number of that kind, and not two that happen to stand side by side. */
const DIGITS_MIN = 7;
const bare = (text: string) => text.replace(/[\-() .+ー]/g, "");
/** The digits, when a folded search is such a number. */
export function digitsOf(needle: string): string | null {
  const digits = bare(needle);
  return digits.length >= DIGITS_MIN && /^\d+$/.test(digits) ? digits : null;
}
/** Every such number in a folded text that has something in between, without it. */
export const numbersIn = (text: string): string[] =>
  (text.match(PARTED) ?? []).flatMap((run) => {
    const digits = bare(run);
    return digits !== run && digits.length >= DIGITS_MIN ? [digits] : [];
  });

// ---- Whether two values say the same ----

/** What a company is does not tell it apart from others, and half of all lists leave it out. */
const KINDS = "(?:株式|有限|合同|合資|合名|相互)会社|\\((?:株|有|同|資|名|相|社|財|医|学|福)\\)|(?:(?:一般|公益|特定)?(?:社団|財団|医療|学校|宗教|社会福祉|特定非営利活動|npo)法人)";
const KIND_BEFORE = new RegExp(`^(?:${KINDS})+`);
const KIND_AFTER = new RegExp(`(?:${KINDS}|様|御中)+$`);
const COMPANY = new Set(["inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "limited", "llc", "llp", "plc", "gmbh"]);
const LATIN = /^[\p{Script=Latin}\p{M}]+$/u;
const KEY_MAX = 200;

/**
 * A value without what is written now this way and now that: also without punctuation, the kind of a company, and the order of the parts of a name in
 * Latin letters. Two values with the same key look the same. null when nothing is left.
 */
export function keyOf(text: string): string | null {
  const folded = fold(text).trim();
  if (/^[^\s@]+@[^\s@]+$/.test(folded)) return folded.slice(0, KEY_MAX);
  const inner = folded.replace(KIND_BEFORE, "").replace(KIND_AFTER, "") || folded;
  let words: string[] = inner.replace(/['.]/g, "").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  while (words.length > 1 && COMPANY.has(words.at(-1)!)) words = words.slice(0, -1);
  if (words.length > 1 && words.every((word) => LATIN.test(word))) words = [...words].sort();
  return words.join("").slice(0, KEY_MAX) || null;
}
