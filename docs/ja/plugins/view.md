# 部品: view（画面に出す）

[English](../../plugins/view.md)（AI が読むのは英語版です）

レコードを、用意された表示で画面に出す。何を見せるかを書けば、Banto が描く。スマホにも広い画面にも、明るい画面にも暗い画面にも合い、開いた人の言語で出る。HTML は書かなくてよい。

設計図に `"plugins": { "view": {} }` と書くだけで使える。設定は `map` だけで、[道路の出る地図](#道路の出る地図)のためのもの。

## 「見せて」と言われたら

1. `show_view` に `title` と `view` を渡す。リンクと、`rows` に見えるものの件数が返る。0 件なら、空の画面に案内せず、そう伝える。
2. リンクを本人に渡す。その端末で初めてのときは、端末で本人を確かめてから開く。

```json
{
  "title": "今月の受注",
  "view": [
    { "show": "numbers", "of": "orders", "where": "month(day) == month(today())", "measures": { "売上": "sum(total)", "件数": "count()" }, "unit": { "売上": "円" } },
    { "show": "bars", "of": "orders", "by": "month(day)", "measures": { "売上": "sum(total)" }, "title": "月ごと" },
    { "show": "table", "of": "orders", "where": "month(day) == month(today())", "sort": "-day" }
  ]
}
```

- 画面には、いつも、開いているときのレコードが出る。開いたままでも、変わったことが映る。
- リンクを知っていて、ここのメンバーである人なら開ける。見えるのは、その人が読めるものだけ。サインインしなければ、だれにも何も見えない。
- ダッシュボードには並ばず、7 日で消える。「残して」と言われたら、`id` だけを付けて `save_shortcut`。「みんなにも」なら、続けて `share_shortcut`。
- 「得意先ごとがいい」と言われたら、`id` と新しい `view` で `show_view`。リンクは同じまま。
- 数字 1 つのように、答えれば済むことは、会話で答える。

## 表示

1 つの view に 6 つまで、上から順に並ぶ。それぞれに `show` と `of`（コレクション）を書き、要れば `where`（`find` と同じ条件）と `title`（見出し）を付ける。

知りたいことから選ぶ。たいていは `numbers`、`bars` か `line`、`table` で足りる。一番わかりやすいものを使い、変わったものは、本人がその名前を言ったときか、ひと目で多くが伝わるときに使う。

### 数字をひと目で

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `numbers` | 大きな数字。`measures`。`than` で比べる相手（`{ "先月": 条件 }`） | `measures` `unit` `than` |
| `gauge` | 目標に対する 1 つの数字を、メーターで。measure は 1 つ。`goal` は数か、`sum(budget)` のような式 | `measures` `unit` `goal` |
| `countdown` | その日まであと何日か、近い順に。`by` は日付の項目 | `by` `fields` `sort` `limit` `with` |

### 多さを比べる

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `bars` | それぞれに 1 本の横棒。`by`、measure 1 つ、棒の内訳は `split` | `by` `measures` `unit` `limit` `split` `sort` |
| `columns` | 縦の棒。名前が短く、数が少ないとき。`by`、measure 1 つ、`split` | `by` `measures` `unit` `limit` `split` `sort` |
| `dumbbell` | それぞれの 2 つの数字を 1 本の線の上に。今年と去年など。`by`、measure 2 つ | `by` `measures` `unit` `limit` `sort` |
| `targets` | それぞれの棒に、あるべき所の印。`by`、measure 2 つ（実績と目標） | `by` `measures` `unit` `limit` `sort` |
| `movers` | 増えたものと減ったもの。`by`、measure 1 つ。`where` がいま、`than` が前 | `by` `measures` `unit` `limit` `than` |
| `slope` | 前からいままでを、それぞれ 1 本の線で。`by`、measure 1 つ。`where` がいま、`than` が前 | `by` `measures` `unit` `limit` `than` |
| `podium` | 上位 3 つを表彰台に、残りを下に。`by`、measure 1 つ | `by` `measures` `unit` `limit` |
| `pareto` | 大半を占める少数を見つける（ABC 分析）。`by`、measure 1 つ | `by` `measures` `unit` `limit` |
| `radar` | 3 〜 8 の軸で、強みと弱み。軸が `by`、measure 1 つ、比べるなら `split` で 3 つまで | `by` `measures` `unit` `limit` `split` |
| `pyramid` | 左右を向かい合わせに。男女の年齢構成など。行が `by`、`split` は 2 つの値 | `by` `measures` `unit` `limit` `split` |
| `likert` | 悪いから良いまでの答えを、真ん中の両側に。質問が `by`、答えが `split`（順に並んだ選ぶ項目） | `by` `measures` `unit` `limit` `split` |
| `pictogram` | それぞれに絵を並べる。`by`、measure 1 つ。`icon` は 🍎 のような印、`step` は 1 つがいくつ分か | `by` `measures` `unit` `limit` `icon` `step` |
| `bubbles` | 量に合わせた大きさの丸。`by`、measure 1 つ | `by` `measures` `unit` `limit` |
| `words` | 多く出るほど大きい言葉。タグなど。`by` | `by` `measures` `unit` `limit` |
| `matrix` | 縦横の集計。行が `by`、列が `across`、measure 1 つ | `by` `measures` `unit` `limit` `across` |

### 全体の中の割合

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `pie` | 輪の中の割合。`by`、measure 1 つ | `by` `measures` `unit` `limit` |
| `waffle` | 割合を 100 のマスで。`by`、measure 1 つ | `by` `measures` `unit` `limit` |
| `treemap` | たくさんの割合を面積で。`by`、measure 1 つ。まとまりごとに分けるなら `split` | `by` `measures` `unit` `limit` `split` |
| `sunburst` | 割合を 2 重の輪で。内側が `by`、外側が `split`、measure 1 つ | `by` `measures` `unit` `limit` `split` |
| `mosaic` | 縦にも横にも割合。幅が `by`、高さが `split`、measure 1 つ | `by` `measures` `unit` `limit` `split` |
| `waterfall` | 足されるものと引かれるもの。`by` と measure 1 つ。または段として measure を 8 つまで、`sum(sales)` と `sum(-cost)` のように | `by` `measures` `unit` `limit` `sort` |

### 時とともに

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `line` | `by` は `month(day)` のような時。measure 3 つまで、`split` | `by` `measures` `unit` `limit` `split` |
| `area` | 合計と内訳の移り変わり。`by` は時、measure 1 つ、`split` | `by` `measures` `unit` `limit` `split` |
| `shares` | 割合の移り変わり。`by` は時、measure 1 つ、`split` | `by` `measures` `unit` `limit` `split` |
| `cumulative` | 積み上がっていく合計。`by` は時、measure 1 つ、`split`、`goal` は数 | `by` `measures` `unit` `limit` `split` `goal` |
| `years` | 今年と前の年を、月ごとに重ねる。`by` は日付の項目、measure 1 つ | `by` `measures` `unit` |
| `control` | いつもの範囲に収まっているか（管理図）。`by` は時、measure 1 つ | `by` `measures` `unit` `limit` |
| `candles` | 日ごとの始値、高値、安値、終値。`by` は日付の項目、`open` `high` `low` `close` は数の項目 | `by` `open` `high` `low` `close` `unit` |
| `sparks` | たくさんのものに、小さな線を 1 本ずつ。`by` は時、`split` は何の線か、measure 1 つ | `by` `measures` `unit` `limit` `split` |
| `bump` | 順位の移り変わり。`by` は時、`split` は何の順位か、measure 1 つ | `by` `measures` `unit` `limit` `split` |
| `heatmap` | 1 年の毎日を、多いほど濃く。`by` は日付の項目、measure 1 つ | `by` `measures` `unit` |
| `punchcard` | 1 週間のうち、忙しい時間。`by` は日時の項目、measure 1 つ | `by` `measures` `unit` |
| `cohort` | 月を追って、どれだけ戻ってくるか。`from` は `customer.joined` のような最初の日、`by` は起きた日、measure 1 つ | `from` `by` `measures` `unit` |

### 数のちらばり

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `histogram` | どの大きさが、どれだけあるか。`by` は数の項目、`step` は柱の幅 | `by` `step` `measures` `unit` |
| `boxes` | まとまりごとの、真ん中と範囲（箱ひげ図）。`by` は分けかた、`value` は数の項目 | `by` `value` `unit` |
| `strip` | 1 件を 1 つの点にして、まとまりごとに。`by`、`value` は数の項目 | `by` `value` `unit` `fields` `with` |
| `scatter` | 2 つの数に関わりがあるか（散布図）。`x` と `y` は数の項目、`size`、`color` | `x` `y` `size` `color` `fields` `with` |

### 段階と流れ

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `funnel` | 段階ごとに、どれだけ残るか。`by` は選ぶ項目、`steps` はその値を順に。失注のような、段階でないものは除く | `by` `steps` `measures` `unit` |
| `sankey` | どこからどこへ、どれだけ流れるか。`by`、`across`、measure 1 つ | `by` `measures` `unit` `limit` `across` |
| `flow` | 前後のある作業を、順に。`after` は、先に終わる作業を指す項目。`color` | `after` `color` `fields` `with` |

### レコードを見る

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `table` | レコードを行に並べる。`fields` `sort` `limit` | `fields` `sort` `limit` `with` |
| `cards` | 1 件を 1 枚に。`fields`、`image` はファイルの項目 | `image` `fields` `sort` `limit` `with` |
| `list` | 見出しの下に、短い行。見出しが `by`、`fields` | `by` `fields` `sort` `limit` `with` |
| `record` | 1 件の全体。どれかは `where` で。それに属するコレクションも | `sort` `limit` `with` |
| `paper` | 1 件を書類の形で。請求書など。どれかは `where` で。`with` で明細、`sum` は合計する項目 | `with` `sum` `unit` |
| `compare` | 2 〜 6 件を横に並べ、違いを示す。どれかは `where` で、`fields` | `fields` `sort` `limit` `with` |
| `feed` | 新しい順に、長い文章と写真も。`by` は日付の項目 | `by` `fields` `limit` `with` |
| `history` | 1 件に起きたことすべてを、いくつものコレクションから。どれかは `where` で、`with` は `["calls", "orders"]` など | `with` |
| `timeline` | 節目を順に。`by` は日付の項目、`fields`、`color` | `by` `color` `fields` `sort` `limit` `with` |
| `contacts` | 電話とメールの付いた名簿。`fields` は名前が先頭、見出しは `by` | `by` `image` `fields` `sort` `limit` `with` |
| `menu` | 名前と値段。見出しが `by`、値段が `value`、`image` | `by` `value` `unit` `image` `fields` `sort` `limit` `with` |
| `reviews` | 書いてもらった感想と、星。星の数が `value`、`fields` は文章が先頭 | `value` `fields` `sort` `limit` `with` |
| `faq` | 押すと答えが開く質問。`fields` は質問が先頭、見出しは `by` | `by` `fields` `sort` `limit` `with` |
| `gallery` | 写真が主役。`image` はファイルの項目、`fields` | `image` `fields` `sort` `limit` `with` |
| `slides` | 1 件ずつ大きく、壁の画面に。`image`、`fields`、`step` は次までの秒数 | `image` `step` `fields` `sort` `limit` `with` |
| `pairs` | 前と後の写真を重ねる。`image` と `image2` はファイルの項目 | `image` `image2` `fields` `sort` `limit` `with` |

### いまの状況

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `board` | 状態ごとの列（カンバン）。`by` は選ぶ項目、`fields` | `by` `fields` `sort` `limit` `with` |
| `swimlanes` | 担当や案件ごとの行がある、カンバン。`by` は選ぶ項目、`lane` | `by` `lane` `fields` `sort` `with` |
| `progress` | 目標のどこまで来たか。`value` は数の項目、`goal` は数の項目か、数 | `value` `goal` `unit` `fields` `sort` `limit` `with` |
| `checklist` | 済んだものと、まだのもの。`value` は、はい・いいえの項目、見出しは `by` | `by` `value` `fields` `sort` `limit` `with` |
| `deadlines` | 期限切れ、今日、今週、その後。`by` は日付の項目。済んだものは `where` で除く | `by` `fields` `sort` `limit` `with` |
| `levels` | 在庫を、最低の量と比べる。`value` は数の項目、`low` と `goal` は数の項目か、数。少ないものが先 | `value` `low` `goal` `unit` `fields` `sort` `limit` `with` |
| `plan` | 席、部屋、卓のすべてと、その状態。`color` は選ぶ項目か、はい・いいえの項目。`by` は階などのまとまり、`row` と `column` は位置を表す数の項目 | `by` `color` `row` `column` `fields` `with` |
| `queue` | 壁の画面に大きな番号。呼び出しなど。`by` は選ぶ項目、`steps` は出す値 | `by` `steps` `fields` `sort` |

### 日付と時刻

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `calendar` | 1 か月。`by` は日付の項目、何日も続くなら `to` か `until`、`color` | `by` `to` `until` `color` `fields` `with` |
| `agenda` | これからのことを、日ごとに。`by` は日付の項目、`color` | `by` `color` `fields` `sort` `limit` `with` |
| `year` | 12 か月の日々に色を付ける。`from` `to` `color` | `from` `to` `until` `color` `fields` `with` |
| `week` | 1 週間を時刻で。`from` と `to` は日時の項目、`color` | `from` `to` `color` `fields` `with` |
| `day` | 1 日を時刻で。人や部屋ごとの列。`from` `to` `lane` `color` | `from` `to` `lane` `color` `fields` `with` |
| `planner` | だれが、どの日に、何を。シフト表など。`by` は日付の項目、`lane`、`color`、`span` は `week` か `month` | `by` `lane` `color` `span` `fields` `with` |
| `attendance` | 人と日ごとの印と、その合計。出勤簿など。`by` は日付の項目、`lane`、`color` は選ぶ項目か、はい・いいえの項目 | `by` `lane` `color` `span` `fields` `with` |
| `timetable` | 毎週同じ時間割。`by` は曜日（1 が月曜）、`row` は時刻か時限、`color` | `by` `row` `color` `fields` `with` |
| `gantt` | 時の上の棒。`from` と、`to`（最後の日）か `until`（また空く日）。`lane` はだれの、何のものか。`span` は `day` `week` `month` `quarter` `year`。`color`。`value` と `goal` で棒を塗る。`after` は先に終わるものから線を引く | `from` `to` `until` `lane` `span` `color` `value` `goal` `after` `fields` `with` |

### つながり

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `tree` | 何が何の下にあるか。`parent` は同じコレクションを指す項目、`value` は足し上げる数の項目 | `parent` `value` `unit` `fields` `with` |
| `org` | 同じことを、上から下への箱で。組織図など。`parent`、`image` | `parent` `image` `fields` `with` |
| `mindmap` | 同じことを、真ん中からの枝で。`parent` | `parent` `fields` `with` |
| `network` | だれがだれとつながっているか。`by` と `across` は 2 つの参照か項目、太さは measure 1 つ | `by` `measures` `unit` `limit` `across` |

### 場所

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `japan` | 都道府県を、多いほど濃く。`by` は都道府県、measure 1 つ | `by` `measures` `unit` |
| `usa` | アメリカの州を、多いほど濃く。`by` は州、measure 1 つ | `by` `measures` `unit` |
| `map` | 道路の出る地図にピンを。プラグインの設定に `map` を書くと使える。`x` は経度、`y` は緯度で、どちらも数の項目。`color`。`route` は、番号を付けて線でつなぐ順の項目。配達の時刻など | `x` `y` `color` `route` `fields` `with` |
| `places` | 地点を、ある位置に。道路は出ない。`x` は経度、`y` は緯度で、どちらも数の項目。`color` | `x` `y` `color` `fields` `with` |

### 印刷する、読み取る

| `show` | 向いていることと、渡すもの | 書けるもの |
| --- | --- | --- |
| `labels` | QR コードの付いたラベル。`code` はコードに入れる項目、`fields`、値段は `value` | `code` `value` `unit` `fields` `sort` `limit` `with` |
| `ticket` | QR コードの付いた、大きな券や会員証を 1 枚。どれかは `where` で、`code`、`image`、`fields` | `code` `image` `fields` `sort` `limit` `with` |

### 書けるもの

- `fields`: 先頭のものが、そのレコードの名前になる。書かなければ、名前にあたる項目と、短い項目をいくつか、見る人が読めるものから選ぶ。大事なものが分かっているときは、書くほうがよい。
- `measures`: 人が読む名前と、計算。書き方は `summarize` と同じで、`count()`、`sum(total)`、`avg(price * qty)`、`min(…)`、`max(…)`。書かなければ、件数を数える。引くときは、マイナスを中に書く。`sum(-cost)`。割合や面積のように足し合わせるものは、`sum` と `count` だけを受け付ける。
- 数字をまとめる `by`、`split`、`across`: 項目か式。`month(day)`、`day`、`customer`、`state`、`weekday(day)` など。`product.group` のように、参照の先の項目でもよい。時とともに見るものには時が要る。`month(…)`、`year(…)`、`date(…)`、日付の項目、または、測った時刻ごとに出すなら日時の項目。レコードのない月や日も、並びに入る。
- `split`: 2 つ目の分けかた。`"by": "month(day)", "split": "shop"` のように書く。多いほうから 5 つに色が付く。
- `where` と `than`: `than` は、名前と条件を 1 組。`"than": { "先月": "month(day) == month(add(today(), -1, 'months'))" }` のように書く。`where` の代わりに使われるので、両方に共通の条件もここに書く。始まったばかりの月は、まる 1 か月と比べると小さく見える。それが困るときは、同じ日数で比べる。
- `color`: 選ぶ項目。状態や種類など。`plan`、`attendance`、`year`、`agenda`、`timeline`、`timetable`、`scatter`、`places`、`flow` は、はい・いいえの項目でもよい。
- `lane`: だれの、何のものか。部屋、車、人など。50 までなら、何も入っていないものも並ぶ。
- `to` と `until`: 日付のとき、`to` は最後の日で、その日も含む。`until` は、また空く日。宿なら、客が発つ日。終わりのないレコードは、続いているものとして出る。`week` で `to` がなければ、どれも 30 分になる。
- `span`: はじめに画面に出る長さ。見る人が変えられ、前後にも送れる。`gantt` では、`day` には時刻が要り、`month` は 5 週間。
- `gantt` の `value` と `goal`: `"value": "percent", "goal": 100` や `"value": "spent", "goal": "budget"` のように書く。`after` は、同じコレクションのレコードを指す項目で、先に終わっていなければならない作業を表す。
- `with`: レコードを出す表示なら、どれにも書ける。このレコードを参照しているコレクションを 4 つまで、`["lines", "payments"]` のように書く。レコードを開くと、その下に出る。選ぶなら、`{ "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }`。`history` では、その中の `on` に、起きた日を表す日付の項目を書ける。
- `map` と `places` の `x` と `y`: `x` が経度、`y` が緯度。
- `code`: QR コードに入るのは 213 バイトまで。リンク、番号、レコードの id など。
- `unit`: 数字の後ろに付くもの。全部に 1 つか、measure ごとに 1 つ。
- `limit`: 200 まで。`record` は 20、`compare` は 6 まで。時のものは新しいほうから、ほかは大きいほうから出る。`sort` を書けば、それに従う。
- 都道府県と州は、日本語か英語の名前、または 13 や CA のような番号と略号で見分ける。`by` は、文章の項目でも、選ぶ項目でも、`customer.prefecture` のような参照の先でもよい。
- `title` と `measures` の名前は、その人の言語で書く。

`boxes`、`scatter`、`tree`、`plan`、`levels` のように、すべてのレコードが要る表示は、2,200 件まで続けて読む。それより多いときは、画面にそう出る。`where` で絞れる。

次のものは、書かなくても付く。設計図のラベル、参照の先の名前、人が読む形の日付と数、押すと出る 1 件のすべての項目、検索、列での並べ替え、グラフのもとの数字。レコードが `limit` より多いときは、検索はワークスペースに聞き、列での並べ替えはできない。

## 道路の出る地図

`map` は、動かしたり拡大したりできる地図の上に、ピンを出す。Banto に入っている [Leaflet](https://leafletjs.com) で描く。背景の地図は外のサーバーから届くので、ワークスペースの設定で入れてから使える。

`"plugins": { "view": { "map": true } }`

| `map` | |
| --- | --- |
| `true` | 標準。全世界。[OpenFreeMap](https://openfreemap.org) が、OpenStreetMap のデータで作っている。申請も鍵も要らず、仕事で使っても無料。いつも動くという約束はない。描くのは Banto 自身で、画面に合わせて明るくも暗くもなり、地名は、地図にあれば見る人の言語で出る |
| `"gsi"` | 日本だけ。国土地理院の地図。出典を書けば、申請なしに無料で使える。出典は画面に出る |
| `{ "url": "https://…/{z}/{x}/{y}.png", "credit": "…", "link": "https://…", "max": 18 }` | 画像を配っている、そのほかのところ。契約している地図の会社など。`credit` は、求められている出典の書き方。`url` に入れた鍵は、地図を開く人みなに見える。サイトのアドレスが伝わらなくても使えるものを選ぶ（この画面からは、ブラウザが伝えない）。OpenStreetMap 自身のサーバーはそれを求めるので、そのデータを使う会社の地図にする。これにするには、人の承認が要る |

- そのサーバーに伝わるのは、地図のどこを見ているかと、見ている人のインターネット上のアドレス。どのサイトの地図でも同じ。ワークスペースのアドレスも、名前などレコードのほかの中身も伝わらない。
- 地図が届かないときも、ピンはそのまま出て、いつものように開ける。下に 1 行、そう出る。
- 設定がなくても、`places` なら同じ地点を無地の上に出せる。外には何も頼まない。
- レコードには、緯度と経度の 2 つの数の項目が要る。43.342 と 142.383 など。Banto は住所を調べない。住所のあるレコードを書くときに、AI が場所を調べて、2 つの数も一緒に書く。場所に自信がなければ、推測せずに空けておく。画面には、場所のないものが何件あるかが出る。
- 近くにあるピンは、近づくまで、数の付いた 1 つにまとまる。スマホでは、1 本の指でページが、2 本の指で地図が動く。押すとレコードが開き、その場所を地図アプリで開くリンクも出る。
- `route` は、ピンに順番の番号を付けて、線でつなぐ。1 日の配達なら `"route": "time"` のように書く。線が表すのは順番で、通る道ではない。

## 地図の写しを、ワークスペースに置く

しなくてよい。誰がどこを見ているかを外のサーバーに知られたくないときや、OpenFreeMap が止まっても地図を残したいときのためのもの。どちらでも、作った view はそのままでよい。コマンド 1 つで置き、1 つで元に戻る。AI が代わりに動かしても、ワークスペースを動かしている人に渡してもよい。

```sh
banto map japan                        # 大きさと費用を言うだけで、何も変えない
banto map japan --yes                  # 写しを置く。それからは、どの地図もこれを使う
banto map off                          # OpenFreeMap に戻す
```

- 範囲は `西,南,東,北` の度で、どこでも選べる。間を空けて、いくつ書いてもよい。`banto map 139.5,35.5,140,35.9` など。全世界は `banto map world`。町や地域の端は、AI が調べる。
- 2026 年 12 月の時点で、日本は 1.7 GB、市とそのまわりは 30〜130 MB、全世界は 88 GB。ワークスペースのほかのファイルと同じところに置く。Cloudflare なら R2 で、10 GB まで無料、その先は 1 GB あたり月 0.015 ドル。
- もとは、OpenFreeMap が毎週公開しているファイル。要るところだけを取り寄せる。途中で止まったら、同じコマンドで続きから。何か月かあとに同じコマンドを動かすと、最新の地図になる。
- 範囲の外は、海岸線、国、大きな都市だけが出て、画面にそう書かれる。
- 使わなくなった写しは、ほかのファイルと同じく、90 日で自然に消える。`banto delete-file` に id を付ければ、すぐに消える。
- 設定では `"map": { "file": "file_…" }` になる。中身は秘密ではなく、ファイルのアドレスを知っていれば、鍵がなくても読める。

view は、見せるだけ。ボタンやフォーム、独自の見た目が要るときは、`html` でショートカットを作る。書き方は `shortcuts` に `guide: true`。
