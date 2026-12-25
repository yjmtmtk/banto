/**
 * What the catalogue says of every display: its name, when to take it, how a person asks an AI for it, and the example that is drawn, over the
 * workspace in sample.ts. A kind without an entry here does not pass the type check, so a new one cannot be forgotten.
 */
import type { PURPOSES, Show } from "../src/plugins/view/kinds.ts";
import type { Data } from "../src/types.ts";
import type { Both } from "./sample.ts";

type Say = (en: string, ja: string) => string;
export interface Shown {
  name: Both;
  /** When it is the right one, in a sentence that fits under a picture. */
  good: Both;
  /** What somebody would say to their AI. */
  ask: Both;
  /** Other words people search it by. */
  also?: string;
  view: (say: Say) => Data;
}

export const HEADINGS: Record<keyof typeof PURPOSES, Both> = {
  "one or a few figures": ["Figures at a glance", "数字をひと目で"],
  "compare amounts": ["Compare amounts", "多さを比べる"],
  "parts of a whole": ["Parts of a whole", "全体の中の割合"],
  "over time": ["Over time", "時とともに"],
  "how numbers are spread": ["How numbers are spread", "数のちらばり"],
  "steps and flows": ["Steps and flows", "段階と流れ"],
  "records": ["Look at records", "記録を見る"],
  "how things stand": ["How things stand", "いまの状況"],
  "dates and hours": ["Dates and hours", "日付と時刻"],
  "what belongs to what": ["What belongs to what", "つながり"],
  "places": ["Places", "場所"],
  "to print or to scan": ["To print or to scan", "印刷する、読み取る"],
};

const sold = (s: Say) => ({ measures: { [s("Sales", "売上")]: "sum(amount)" }, unit: s("JPY", "円") });
const THIS = "month(at) == month(today())";
const LAST = "month(at) == month(add(today(), -1, 'months'))";
const BEFORE = "month(at) == month(add(today(), -2, 'months'))";
const POINTS = "avg(if(answer == 'a', 1, if(answer == 'b', 2, if(answer == 'c', 3, if(answer == 'd', 4, 5)))))";

export const SHOWN: Record<Show, Shown> = {
  numbers: {
    name: ["Large figures", "大きな数字"], good: ["The few figures you look at first, with how they changed", "まず知りたい数字を大きく。前との差も"], ask: ["Show me this month's sales and orders in large figures, next to last month's", "今月の売上と件数を、先月との差も付けて大きく見せて"], also: "KPI 集計 合計 サマリー summary total",
    view: (s) => ({ of: "sales", where: THIS, than: { [s("Last month", "先月")]: LAST }, measures: { [s("Sales", "売上")]: "sum(amount)", [s("Orders", "件数")]: "count()", [s("Average", "平均")]: "avg(amount)" }, unit: { [s("Sales", "売上")]: s("JPY", "円"), [s("Orders", "件数")]: s("", "件"), [s("Average", "平均")]: s("JPY", "円") } }),
  },
  gauge: {
    name: ["Gauge", "メーター"], good: ["How far one figure is on its way to a goal", "目標まで、いまどのくらいか"], ask: ["How close are we to this month's budget? Show me a gauge", "今月の予算にどこまで届いたか、メーターで見せて"], also: "達成率 目標 speedometer goal ゲージ",
    view: (s) => ({ of: "plans", where: "month == month(today())", measures: { [s("Sales", "売上")]: "sum(actual)" }, goal: "sum(plan)", unit: s("JPY", "円") }),
  },
  countdown: { name: ["Countdown", "あと何日"], good: ["How many days are left, the nearest first", "その日まであと何日か、近い順に"], ask: ["How many days are left until each event?", "行事まであと何日か、近い順に見せて"], also: "カウントダウン 残り日数 days left", view: () => ({ of: "events", by: "day", fields: ["name", "place"], limit: 6 }) },

  bars: { name: ["Bars", "横棒グラフ"], good: ["Which is more. The first choice for comparing", "どれが多いか。比べるなら、まずこれ"], ask: ["Show me sales by kind of goods as bars", "分類ごとの売上を棒グラフで見せて"], also: "棒グラフ bar chart ランキング ranking", view: (s) => ({ of: "sales", by: "good.group", ...sold(s) }) },
  columns: { name: ["Columns", "縦棒グラフ"], good: ["A few short names, with what each is made of", "数の少ない比較を、内訳も付けて"], ask: ["How do people pay? Columns, split by shop", "支払い方法ごとの件数を、店の内訳も付けて縦の棒で"], also: "棒グラフ 積み上げ stacked bar column chart", view: (s) => ({ of: "sales", by: "how", split: "shop", measures: { [s("Orders", "件数")]: "count()" }, unit: s("", "件") }) },
  dumbbell: { name: ["Two points", "2点の差"], good: ["The gap between two figures of each", "それぞれの、2つの数字のひらき"], ask: ["Show me the gap between last year and this year for each shop", "店ごとに、前年と今年のひらきを見せて"], also: "ダンベル dumbbell 前年比 比較 gap", view: (s) => ({ of: "plans", by: "shop", measures: { [s("Last year", "前年")]: "sum(last)", [s("This year", "今年")]: "sum(actual)" }, unit: s("JPY", "円") }) },
  targets: { name: ["Bars with a target", "目標付きの棒"], good: ["What is reached and what falls short", "届いたものと、足りないもの"], ask: ["Which shops made their budget? Bars with a mark at the target", "店ごとの実績を、予算の印も付けて見せて"], also: "予実 予算 実績 bullet chart ブレット", view: (s) => ({ of: "plans", by: "shop", measures: { [s("Actual", "実績")]: "sum(actual)", [s("Budget", "予算")]: "sum(plan)" }, unit: s("JPY", "円") }) },
  movers: { name: ["Up and down", "増えたもの、減ったもの"], good: ["What rose and what fell since last time", "前と比べて、上がったものと下がったもの"], ask: ["What sold better and what sold worse than the month before?", "前の月より売れたものと、売れなくなったものを見せて"], also: "増減 変化 前月比 change diverging", view: (s) => ({ of: "sales", by: "good", where: LAST, than: { [s("The month before", "その前の月")]: BEFORE }, ...sold(s), limit: 10 }) },
  slope: { name: ["Slopes", "前といま"], good: ["From then to now, one line for each", "前からいまへ、1本ずつの線で"], ask: ["Draw a line for each item from the month before to last month", "商品ごとに、前の月から先月への変化を線で見せて"], also: "スロープ slope 変化 比較", view: (s) => ({ of: "sales", by: "good", where: LAST, than: { [s("The month before", "その前の月")]: BEFORE }, ...sold(s), limit: 7 }) },
  podium: { name: ["Podium", "表彰台"], good: ["The best three, and who comes after them", "上位3つと、その次に続くもの"], ask: ["Put our three best sellers on a podium", "売れ筋の上位3つを、表彰台で見せて"], also: "ランキング 順位 ranking top 3 ベスト", view: (s) => ({ of: "sales", by: "good", ...sold(s), limit: 8 }) },
  pareto: { name: ["ABC analysis", "ABC分析"], good: ["The few that bring in most of it", "売上の大半をつくる、少しのもの"], ask: ["Which goods make up most of our sales? Do an ABC analysis", "売上の大半を占めている商品を、ABC分析で見せて"], also: "パレート図 pareto 80:20 重点", view: (s) => ({ of: "sales", by: "good", ...sold(s) }) },
  radar: { name: ["Radar", "レーダーチャート"], good: ["Strong and weak sides, over several points", "いくつもの面から、強みと弱みを"], ask: ["Compare the survey answers of men and women on a radar chart", "アンケートの点を、男女で重ねてレーダーチャートに"], also: "クモの巣 spider chart 評価 バランス", view: (s) => ({ of: "answers", by: "question", split: "sex", measures: { [s("Points", "点")]: POINTS } }) },
  pyramid: { name: ["Two sides", "人口ピラミッド"], good: ["Two groups back to back, row by row", "2つのまとまりを、左右に向かい合わせて"], ask: ["Show me the ages of our guests, men on one side and women on the other", "お客様の年代を、男女を左右に分けて見せて"], also: "population pyramid 年齢 男女 構成", view: (s) => ({ of: "answers", by: "age", split: "sex", unit: s("", "人") }) },
  likert: { name: ["Survey answers", "アンケートの答え"], good: ["More good than bad, or the other way round?", "満足と不満、どちらに寄っているか"], ask: ["Show me the survey, from very bad to very good for each question", "アンケートの結果を、質問ごとに不満から満足まで並べて"], also: "満足度 リッカート likert 5段階 survey", view: () => ({ of: "answers", by: "question", split: "answer" }) },
  pictogram: { name: ["Rows of pictures", "絵で数える"], good: ["Amounts anybody understands, even children", "だれにでも伝わる、絵の数で"], ask: ["Show me how many we sold of each kind, as rows of little breads", "分類ごとに売れた数を、パンの絵を並べて見せて"], also: "ピクトグラム pictogram アイコン icon 絵グラフ", view: (s) => ({ of: "sales", by: "good.group", icon: "🍞", measures: { [s("Sold", "個数")]: "sum(qty)" }, unit: s("", "個") }) },
  bubbles: { name: ["Bubbles", "丸の大きさ"], good: ["Large and small, at one glance", "大きいものと小さいものを、ひと目で"], ask: ["Show me sales by item as bubbles", "商品ごとの売上を、丸の大きさで見せて"], also: "バブル bubble chart 円", view: (s) => ({ of: "sales", by: "good", ...sold(s) }) },
  words: { name: ["Word cloud", "言葉の大きさ"], good: ["What comes up most", "多く出てくる言葉ほど大きく"], ask: ["Show me what is bought most often as a word cloud", "よく買われるものを、言葉の大きさで見せて"], also: "ワードクラウド タグ tag cloud", view: (s) => ({ of: "sales", by: "good", unit: s("times", "回") }) },
  matrix: { name: ["Table of two things", "縦横の集計表"], good: ["Every combination of two things, darker for more", "2つの組み合わせのすべてを、多いほど濃く"], ask: ["Make a table of sales, items down and shops across", "売上を、縦に商品、横に店の表にして"], also: "クロス集計 ピボット pivot table マトリクス heatmap", view: (s) => ({ of: "sales", by: "good", across: "shop", ...sold(s) }) },

  pie: { name: ["Ring", "円グラフ"], good: ["How large a share the largest have", "大きなものが、全体のどれだけを占めるか"], ask: ["What share of our sales has each item? As a ring", "売上に占める商品の割合を、円グラフで"], also: "ドーナツ パイ pie donut chart 構成比 シェア", view: (s) => ({ of: "sales", by: "good", ...sold(s), limit: 5 }) },
  waffle: { name: ["100 squares", "100のマス"], good: ["Percentages you can count", "何パーセントかを、数えられる形で"], ask: ["Out of 100 customers, how many pay by which means?", "支払い方法の割合を、100のマスで見せて"], also: "ワッフル waffle 割合 パーセント", view: (s) => ({ of: "sales", by: "how", unit: s("", "件") }) },
  treemap: { name: ["Areas", "面積の割合"], good: ["Many shares at once, group by group", "たくさんの割合を、まとまりごとに"], ask: ["Show me all items as areas, by kind", "全商品の売上を、分類ごとにまとめて面積で"], also: "ツリーマップ treemap 構成", view: (s) => ({ of: "sales", by: "good.group", split: "good", ...sold(s) }) },
  sunburst: { name: ["Two rings", "2重の円グラフ"], good: ["Shares, and what those are made of", "割合と、その中の内訳まで"], ask: ["A ring of the kinds, with the items around it", "分類の割合と、その中の商品の割合を2重の円で"], also: "サンバースト sunburst 内訳 階層", view: (s) => ({ of: "sales", by: "good.group", split: "good", ...sold(s) }) },
  mosaic: { name: ["Mosaic", "幅と高さの割合"], good: ["Shares in both directions at the same time", "2つの割合を、幅と高さで同時に"], ask: ["How large is each shop, and how do people pay there? In one picture", "店の売上の大きさと、支払い方法の割合を1枚で"], also: "モザイク mosaic marimekko メッコ", view: (s) => ({ of: "sales", by: "shop", split: "how", ...sold(s) }) },
  waterfall: {
    name: ["Waterfall", "滝グラフ"], good: ["What is added, what is taken away and what remains", "何が足され、何が引かれて、いくら残ったか"], ask: ["Take the costs off our sales one by one and show me what is left", "売上から費用を順に引いて、いくら残るか見せて"], also: "ウォーターフォール 利益 損益 profit",
    view: (s) => ({ of: "plans", measures: { [s("Sales", "売上")]: "sum(actual)", [s("Ingredients", "材料費")]: "sum(-plan * 0.31)", [s("Wages", "人件費")]: "sum(-plan * 0.33)", [s("Rent", "家賃")]: "sum(-plan * 0.08)", [s("Grants", "補助金")]: "sum(last * 0.05)" }, unit: s("JPY", "円") }),
  },

  line: { name: ["Lines", "折れ線グラフ"], good: ["How it goes, month by month. The first choice for time", "月ごとの動き。時の流れなら、まずこれ"], ask: ["Show me sales month by month, a line for each shop", "月ごとの売上を、店ごとの折れ線で"], also: "推移 line chart trend 月次", view: (s) => ({ of: "sales", by: "month(at)", split: "shop", ...sold(s) }) },
  area: { name: ["Layers", "積み重ねの面"], good: ["The total over time, and what it is made of", "合計の動きと、その中身を一緒に"], ask: ["Show me sales over time, with the kinds on top of each other", "売上の移り変わりを、分類を積み重ねて見せて"], also: "面グラフ area chart stacked 推移", view: (s) => ({ of: "sales", by: "month(at)", split: "good.group", ...sold(s) }) },
  shares: { name: ["Shares over time", "割合の移り変わり"], good: ["Who gains, whatever the total does", "合計にかかわらず、どれが伸びているか"], ask: ["Is cash used less than before? Show me the shares by month", "現金払いは減っているか、月ごとの割合で見せて"], also: "100% 構成比 推移 percentage", view: (s) => ({ of: "sales", by: "month(at)", split: "how", measures: { [s("Sales", "売上")]: "sum(amount)" } }) },
  cumulative: { name: ["Running total", "積み上がる合計"], good: ["Whether you will reach the goal in time", "このまま目標に届くか"], ask: ["Add up last month's sales day by day, with our goal", "先月の売上が目標に届くまでを、日ごとの積み上げで"], also: "累計 cumulative 目標 進み", view: (s) => ({ of: "sales", by: "date(at)", where: LAST, ...sold(s), goal: 130000 }) },
  years: { name: ["Year over year", "今年と前の年"], good: ["This year laid over the ones before", "同じ月どうしを、年ごとに重ねて"], ask: ["Lay this year's sales over last year's", "今年の売上を、去年に重ねて見せて"], also: "前年比 前年同月 yoy 季節", view: (s) => ({ of: "sales", by: "at", ...sold(s) }) },
  control: { name: ["Control chart", "管理図"], good: ["A day that is out of line stands out", "いつもと違う日が、すぐわかる"], ask: ["Is the fridge as cold as it should be? Mark the days that are not", "冷蔵庫の温度に、いつもと違う日がないか見せて"], also: "異常 温度 品質 HACCP quality limits", view: (s) => ({ of: "temps", by: "day", measures: { [s("Fridge", "冷蔵庫")]: "avg(value)" }, unit: "℃" }) },
  candles: { name: ["Candlesticks", "ローソク足"], good: ["Prices with their highs and lows", "値動きを、高値と安値まで"], ask: ["Show me the wheat price as candlesticks", "小麦の相場を、ローソク足で"], also: "株価 相場 candlestick stock 為替", view: (s) => ({ of: "rates", by: "day", open: "open", high: "high", low: "low", close: "close", unit: s("JPY", "円") }) },
  sparks: { name: ["Small lines", "小さな折れ線"], good: ["Many at once, one small line each", "たくさんのものの動きを、一度に"], ask: ["Show me the trend of every item, small, below each other", "全商品の売上の動きを、小さな線で並べて"], also: "スパークライン sparkline 推移 一覧", view: (s) => ({ of: "sales", by: "month(at)", split: "good", ...sold(s) }) },
  bump: { name: ["Ranking over time", "順位の移り変わり"], good: ["Who overtook whom", "どれが、どれを抜いたか"], ask: ["How did the ranking of our items change month by month?", "商品の売れ行きの順位が、月ごとにどう変わったか"], also: "順位 バンプ bump chart ranking", view: (s) => ({ of: "sales", by: "month(at)", split: "good", ...sold(s), limit: 7 }) },
  heatmap: { name: ["A year of days", "1年の濃淡"], good: ["The busy days of a whole year", "1年のうち、多かった日"], ask: ["Which days of the year sold most? Darker for more", "この1年で売れた日を、色の濃さで見せて"], also: "ヒートマップ heatmap calendar 草", view: (s) => ({ of: "sales", by: "at", ...sold(s) }) },
  punchcard: { name: ["Busy hours", "混む時間"], good: ["Which hours of the week are busy", "何曜日の何時に、人が多いか"], ask: ["When in the week are we busiest?", "1週間のうち、混むのは何曜日の何時か見せて"], also: "曜日 時間帯 ピーク peak hours heatmap", view: (s) => ({ of: "sales", by: "at", unit: s("", "件") }) },
  cohort: { name: ["Who comes back", "また来た人"], good: ["Whether new customers stay with you", "初めて来た月ごとに、その後も来ているか"], ask: ["Do new customers come back? Month by month since their first visit", "初めて来た月ごとに、その後どれだけ来てくれたか見せて"], also: "コホート cohort リピート 定着 retention", view: (s) => ({ of: "sales", from: "customer.joined", by: "at", unit: s("", "回") }) },

  histogram: { name: ["Histogram", "ヒストグラム"], good: ["Which sizes are common and which are rare", "どのくらいのものが、いちばん多いか"], ask: ["How old are our guests? In steps of ten years", "お客様の年齢を、10歳きざみで見せて"], also: "分布 度数 distribution", view: (s) => ({ of: "answers", by: "year", step: 10, unit: s("", "人") }) },
  boxes: { name: ["Box plot", "箱ひげ図"], good: ["The middle, the range and what is far off", "真ん中と幅、飛び抜けた値まで"], ask: ["How much does each age group spend, usually and at most?", "年代ごとに使った額の、真ん中と幅を見せて"], also: "ばらつき box plot 中央値 median", view: (s) => ({ of: "answers", by: "age", value: "spent", unit: s("JPY", "円") }) },
  strip: { name: ["Dots in rows", "点で1つずつ"], good: ["Every single one, by group", "まとめずに、1件ずつの位置で"], ask: ["Show me the price of every item as a dot, by kind", "商品の値段を1つずつ点にして、分類ごとに並べて"], also: "ストリップ strip plot 分布", view: (s) => ({ of: "goods", by: "group", value: "price", unit: s("JPY", "円") }) },
  scatter: { name: ["Scatter plot", "散布図"], good: ["Whether two things go together", "2つのことに、関わりがあるか"], ask: ["Do people who stay longer spend more?", "長くいる人ほど多く使うのか、散布図で見せて"], also: "相関 correlation scatter 関係", view: () => ({ of: "answers", x: "stay", y: "spent", color: "sex" }) },

  funnel: { name: ["Funnel", "段階ごとの残り"], good: ["At which step you lose them", "どの段階で減っているか"], ask: ["How many inquiries make it to a contract, step by step?", "問い合わせから契約まで、段階ごとにどれだけ残るか"], also: "ファネル じょうご funnel 成約率 conversion", view: (s) => ({ of: "deals", by: "state", steps: ["lead", "talk", "offer", "win"], unit: s("", "件") }) },
  sankey: { name: ["Streams", "流れの太さ"], good: ["What goes from where to where, and how much", "どこから来て、どこへ行くか"], ask: ["Where do our inquiries come from, and how do they end?", "きっかけごとの商談が、どの段階まで進んだか流れで見せて"], also: "サンキー sankey 流入", view: (s) => ({ of: "deals", by: "from", across: "state", measures: { [s("Expected", "見込み")]: "sum(amount)" }, unit: s("JPY", "円") }) },
  flow: { name: ["Order of work", "作業の順番"], good: ["What has to be done before what", "何が終われば、次に進めるか"], ask: ["Show me the work for the new shop in the order it has to be done", "開店までの作業を、前後のつながりで見せて"], also: "フローチャート 工程 PERT flowchart 依存", view: () => ({ of: "tasks", after: "after", color: "state", fields: ["name", "who"] }) },

  table: { name: ["Table", "表"], good: ["Everything in rows, to sort and search", "行に並べて、並べ替えたり探したり"], ask: ["Show me all goods in a table, with price and stock", "商品を、値段と在庫も付けて表で見せて"], also: "一覧 リスト list spreadsheet", view: () => ({ of: "goods", fields: ["name", "group", "price", "stock"] }) },
  cards: { name: ["Cards", "カード"], good: ["One block for each, with its picture", "1件を1枚に、写真も付けて"], ask: ["Show me our goods as cards with photos", "商品を、写真付きのカードで並べて"], also: "タイル tiles 写真", view: () => ({ of: "goods", image: "photo", fields: ["name", "group", "price"] }) },
  list: { name: ["List with headings", "見出し付きの一覧"], good: ["Short lines under headings", "まとまりごとに、短い行で"], ask: ["List our goods by kind, with price and stock", "商品を分類ごとに分けて、短い一覧にして"], also: "リスト グループ grouped", view: () => ({ of: "goods", by: "group", fields: ["name", "price", "stock"] }) },
  record: { name: ["One record in full", "1件をすべて"], good: ["All about one, with what belongs to it", "1件の全体と、それに付くもの"], ask: ["Show me everything about invoice 2026-118", "請求書 2026-118 の中身を全部見せて"], also: "詳細 detail 明細", view: () => ({ of: "invoices", limit: 1, with: ["lines"] }) },
  paper: { name: ["Document", "書類"], good: ["An invoice or a slip, as it would look on paper", "請求書や伝票を、紙の形で"], ask: ["Show me invoice 2026-118 the way it looks on paper", "請求書 2026-118 を、書類の形で見せて"], also: "請求書 見積書 伝票 invoice 納品書 領収書", view: (s) => ({ of: "invoices", with: ["lines"], sum: "amount", unit: s("JPY", "円") }) },
  compare: { name: ["Side by side", "横に並べて比べる"], good: ["2 to 6 next to each other, with what differs", "2〜6件の、違うところがわかる"], ask: ["Compare these three breads side by side", "この3つのパンを、横に並べて比べて"], also: "比較表 comparison 違い", view: () => ({ of: "goods", where: "group == 'bread'", limit: 3, fields: ["name", "price", "weight", "days", "allergy"] }) },
  feed: { name: ["Feed", "新しい順"], good: ["The latest first, with everything that was written", "新しいものから、書かれたことをそのまま"], ask: ["Show me the latest reviews", "届いた口コミを、新しい順に見せて"], also: "日報 フィード timeline 投稿 お知らせ", view: () => ({ of: "reviews", by: "day" }) },
  history: { name: ["History of one", "1件のこれまで"], good: ["All that happened, from every side, in one line", "電話も来店も、起きたことを1本に"], ask: ["What has happened with Hanako Yamada so far? Calls and visits", "山田さんとのこれまでを、電話も来店もまとめて"], also: "履歴 経緯 カルテ CRM 対応", view: (s) => ({ of: "customers", where: `name == '${s("Hanako Yamada", "山田 花子")}'`, with: ["calls", "visits"] }) },
  timeline: { name: ["Milestones", "年表"], good: ["What happened and what is still to come", "これまでと、これからの節目"], ask: ["Put this year's events on a timeline", "1年の行事を、年表のように並べて"], also: "タイムライン 沿革 timeline 節目", view: () => ({ of: "events", by: "day", fields: ["name", "place"], color: "kind" }) },
  contacts: { name: ["Contacts", "名簿"], good: ["Tap to call or to write", "押せば、電話やメールができる"], ask: ["Show me our staff with phone and mail, by team", "スタッフの名簿を、部署ごとに電話付きで"], also: "連絡先 電話帳 address book 社員", view: () => ({ of: "staff", by: "team", image: "face", fields: ["name", "role", "phone", "mail"] }) },
  menu: { name: ["Menu", "お品書き"], good: ["Names and prices, as guests know them", "名前と値段を、お店のメニューのように"], ask: ["Make me a menu, by kind, with photos", "商品を、お品書きのように見せて"], also: "メニュー 価格表 price list 料金", view: (s) => ({ of: "goods", by: "group", value: "price", unit: s("JPY", "円"), image: "photo", fields: ["name", "text"] }) },
  reviews: { name: ["Reviews", "口コミと星"], good: ["The stars, and what people wrote", "星の数と、書いてもらった感想"], ask: ["Show me our reviews with their stars", "口コミを、星の数も付けて見せて"], also: "評価 レビュー rating 感想", view: () => ({ of: "reviews", value: "stars", fields: ["text", "name", "day"] }) },
  faq: { name: ["Questions and answers", "よくある質問"], good: ["Tap a question to read its answer", "質問を押すと、答えが開く"], ask: ["Show me the usual questions with their answers", "よくある質問と答えを見せて"], also: "FAQ Q&A マニュアル 手順", view: () => ({ of: "faqs", by: "group" }) },
  gallery: { name: ["Gallery", "写真の一覧"], good: ["When the pictures say it best", "写真が主役のとき"], ask: ["Show me the photos of all goods", "商品の写真を並べて見せて"], also: "ギャラリー gallery photos 画像 アルバム", view: () => ({ of: "goods", image: "photo", fields: ["name", "price"] }) },
  slides: { name: ["Slides", "1枚ずつ大きく"], good: ["For a screen on the wall that goes on by itself", "壁の画面に。自動で次へ進む"], ask: ["Run our goods as slides on the screen in the shop", "店の画面に、商品を1つずつ大きく流して"], also: "スライドショー サイネージ signage slideshow", view: () => ({ of: "goods", image: "photo", fields: ["name", "text", "price"], step: 5 }) },
  pairs: { name: ["Before and after", "前と後"], good: ["Two photos on top of each other, to slide across", "2枚の写真を重ねて、指でずらして"], ask: ["Show me the shop front before and after the work", "外壁工事の前と後を、重ねて見せて"], also: "ビフォーアフター before after 施工", view: () => ({ of: "works", image: "before", image2: "after", fields: ["name", "place", "days"] }) },

  board: { name: ["Board", "カンバン"], good: ["Who is at which step", "いま、どの段階に何があるか"], ask: ["Show me our inquiries as a board, by step", "商談を、段階ごとのカンバンで見せて"], also: "ボード kanban 進捗 案件管理", view: () => ({ of: "deals", by: "state", fields: ["name", "who", "amount"] }) },
  swimlanes: { name: ["Board by person", "担当ごとのカンバン"], good: ["Who has too much on their hands", "だれが、何を抱えているか"], ask: ["The same board, with a row for each person in charge", "商談のカンバンを、担当ごとに分けて"], also: "スイムレーン swimlane 担当別", view: () => ({ of: "deals", by: "state", lane: "who", fields: ["name", "amount"] }) },
  progress: { name: ["Progress bars", "進み具合"], good: ["How much of its goal each one has reached", "それぞれが、目標のどこまで来たか"], ask: ["How full are our shelves? A bar for each item", "棚がどこまで埋まっているか、商品ごとに見せて"], also: "進捗 達成率 percent progress bar", view: () => ({ of: "goods", value: "stock", goal: "most", limit: 6 }) },
  checklist: { name: ["Checklist", "チェックリスト"], good: ["What is done and what is still open", "済んだことと、残っていること"], ask: ["What is left to do before we open? By place", "開店までに残っていることを、場所ごとのチェックリストで"], also: "やること todo 点検 確認", view: () => ({ of: "tasks", by: "place", value: "ready", fields: ["name", "who"] }) },
  deadlines: { name: ["Deadlines", "期限"], good: ["Overdue first, then today and this week", "過ぎたもの、今日、今週の順に"], ask: ["What is overdue, and what is due this week?", "期限が過ぎたものと、今週のものを見せて"], also: "締切 納期 due overdue 遅れ", view: () => ({ of: "tasks", by: "due", where: "state != 'done'", fields: ["name", "who", "state"] }) },
  levels: { name: ["Stock levels", "在庫"], good: ["What runs out first", "足りないものから順に"], ask: ["What do we have to order? Lowest stock first", "足りなくなりそうな商品から、在庫を見せて"], also: "在庫 発注 残量 inventory stock", view: (s) => ({ of: "goods", value: "stock", low: "least", goal: "most", unit: s("", "個") }) },
  plan: { name: ["Seating plan", "座席表"], good: ["What is free, and where", "どこが空いているか、その場所で"], ask: ["Which seats are free? As a plan, by floor", "空いている席を、階ごとの座席表で見せて"], also: "席 部屋 客室 seat map 空室 駐車場", view: () => ({ of: "seats", color: "state", by: "floor", row: "row", column: "column" }) },
  queue: { name: ["Now calling", "呼び出しの画面"], good: ["Large, for people who are waiting", "待っている人に見せる、大きな字で"], ask: ["Put what is being worked on on the screen on the wall", "いま対応中のものを、壁の画面に大きく出して"], also: "番号 待ち 受付 queue 順番 調理中", view: () => ({ of: "deals", by: "state", steps: ["talk", "offer"], fields: ["name"] }) },

  calendar: { name: ["Calendar", "カレンダー"], good: ["The whole month, with what takes several days", "1か月の予定を、何日も続くものまで"], ask: ["Show me our events on a calendar", "行事をカレンダーで見せて"], also: "月 予定表 calendar month schedule", view: () => ({ of: "events", by: "day", to: "end", color: "kind" }) },
  agenda: { name: ["Agenda", "これからの予定"], good: ["What comes next, day by day", "次に何があるか、日ごとに"], ask: ["Which bookings are coming up?", "これからの予約を、日ごとに見せて"], also: "予定 スケジュール agenda upcoming", view: () => ({ of: "books", by: "from", color: "kind", fields: ["guest", "room"] }) },
  year: { name: ["Year planner", "年間カレンダー"], good: ["Twelve months on one page", "12か月を、1枚で"], ask: ["Show me the whole year with fairs and closed days in color", "1年分のカレンダーに、催しと休みを色で"], also: "年間 annual 予定 休業日", view: () => ({ of: "events", from: "day", to: "end", color: "kind" }) },
  week: { name: ["Week", "1週間の時間表"], good: ["Seven days, hour by hour", "7日間を、時刻の順に"], ask: ["Show me this week's bookings by the hour", "今週の予約を、時刻の表で見せて"], also: "週 weekly 時間 予約表", view: () => ({ of: "books", from: "from", to: "to", color: "kind" }) },
  day: { name: ["Day by room", "1日の予約表"], good: ["Today, with a column for each room or person", "今日を、部屋や人ごとの列で"], ask: ["Which rooms are taken today, and when?", "今日の予約を、部屋ごとに時刻で見せて"], also: "部屋 会議室 daily resource 空き", view: () => ({ of: "books", from: "from", to: "to", lane: "room", color: "kind" }) },
  planner: { name: ["Shift plan", "シフト表"], good: ["Who works when", "だれが、いつ、どの番か"], ask: ["Show me this week's shifts", "今週のシフト表を見せて"], also: "勤務表 roster shift schedule 当番", view: () => ({ of: "shifts", by: "day", lane: "staff", color: "kind" }) },
  attendance: { name: ["Attendance", "出勤簿"], good: ["A month of marks, added up", "1か月分の印と、その合計"], ask: ["Show me this month's attendance, with sums", "今月の出勤簿を、日数の合計付きで"], also: "出欠 勤怠 出席 attendance", view: () => ({ of: "shifts", by: "day", lane: "staff", color: "kind" }) },
  timetable: { name: ["Timetable", "時間割"], good: ["What is the same every week", "毎週くり返すものを"], ask: ["Show me the timetable of the baking school", "教室の時間割を見せて"], also: "授業 学校 timetable class 毎週", view: () => ({ of: "lessons", by: "weekday", row: "period", color: "kind", fields: ["subject", "teacher"] }) },
  gantt: { name: ["Gantt chart", "ガントチャート"], good: ["What takes how long, and what overlaps", "いつからいつまでか、何が重なるか"], ask: ["Show me the next months as a Gantt chart", "これからの予定を、ガントチャートで見せて"], also: "工程表 gantt 計画 project", view: () => ({ of: "events", from: "day", to: "end", span: "quarter", color: "kind" }) },

  tree: { name: ["Tree", "階層"], good: ["What stands under what, added up", "何が何の下にあるか、合計も付けて"], ask: ["What is the bicycle made of, and what does it cost?", "自転車の部品を、原価も足し上げて階層で"], also: "ツリー 部品表 BOM 分類 folder", view: (s) => ({ of: "parts", parent: "parent", value: "cost", unit: s("JPY", "円") }) },
  org: { name: ["Organisation chart", "組織図"], good: ["Who reports to whom", "だれが、だれの下にいるか"], ask: ["Draw our organisation chart, with photos", "組織図を、写真も付けて見せて"], also: "組織 体制 org chart 上司 部下", view: () => ({ of: "staff", parent: "boss", image: "face", fields: ["name", "role"] }) },
  mindmap: { name: ["Mind map", "マインドマップ"], good: ["Thoughts that branch out from one", "1つの考えから、枝が広がるように"], ask: ["Put our ideas for the new shop on a mind map", "新しい店の考えを、マインドマップにして"], also: "アイデア mindmap 整理 発想", view: () => ({ of: "ideas", parent: "parent" }) },
  network: { name: ["Network", "つながりの図"], good: ["Who is connected with what, and how closely", "だれが何とつながっているか、その強さも"], ask: ["Which customers buy which kinds?", "どのお客様が、どの分類をよく買うか、つながりで見せて"], also: "ネットワーク 相関図 network graph 関係", view: () => ({ of: "sales", by: "customer", across: "good.group" }) },

  japan: { name: ["Map of Japan", "日本地図"], good: ["The prefectures, darker for more", "都道府県を、多いほど濃く"], ask: ["Where in Japan do our customers live? Colour the map by sales", "売上を、都道府県で塗り分けた日本地図で"], also: "都道府県 地域 choropleth 地図", view: (s) => ({ of: "sales", by: "customer.pref", ...sold(s) }) },
  usa: { name: ["Map of the USA", "アメリカの地図"], good: ["The states, darker for more", "アメリカの州を、多いほど濃く"], ask: ["Colour the states by what they ordered", "米国からの注文を、州ごとに塗り分けて"], also: "州 states choropleth 地図", view: (s) => ({ of: "states", by: "state", measures: { [s("Orders", "注文")]: "sum(amount)" }, unit: "USD" }) },
  map: { name: ["Street map", "道路の出る地図"], good: ["Where to go, and in which order", "どこへ、どの順に行くか"], ask: ["Show me this morning's deliveries on a map, in their order", "今朝の配達先を、回る順に地図で見せて"], also: "マップ ルート 配達 ピン route pins delivery", view: () => ({ of: "spots", x: "lng", y: "lat", color: "kind", route: "at", fields: ["name", "at"] }) },
  places: { name: ["Points without streets", "位置だけの図"], good: ["Where they lie, without any map service", "地図のサービスを使わず、位置だけ"], ask: ["Show me where our places lie, without a map", "拠点の位置関係だけ、簡単に見せて"], also: "座標 位置 coordinates 拠点", view: () => ({ of: "spots", x: "lng", y: "lat", color: "kind" }) },

  labels: { name: ["Labels", "ラベル"], good: ["A sheet of labels with QR codes", "QRコード付きのラベルを、まとめて"], ask: ["Make labels with price and QR code for our goods", "商品の値札ラベルを、QRコード付きで作って"], also: "値札 シール QR label print 棚札", view: (s) => ({ of: "goods", code: "code", value: "price", unit: s("JPY", "円"), fields: ["name", "weight"], limit: 8 }) },
  ticket: { name: ["Ticket", "チケット"], good: ["To hold up at the door", "入口で見せる、大きな1枚"], ask: ["Show me the ticket for the concert with its QR code", "コンサートの入場券を、QRコード付きで出して"], also: "入場券 会員証 券 pass QR 受付", view: () => ({ of: "tickets", code: "code", image: "photo", fields: ["name", "guest", "day", "seat"] }) },
};
