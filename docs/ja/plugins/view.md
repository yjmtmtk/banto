# 部品: view（画面に出す）

[English](../../plugins/view.md)（AI が読むのは英語版です）

レコードを、用意された表示で画面に出す。何を見せるかを書けば、Banto が描く。スマホにも広い画面にも、明るい画面にも暗い画面にも合い、開いた人の言語で出る。HTML は書かなくてよい。

設計図に `"plugins": { "view": {} }` と書くだけで使える。設定はない。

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

| `show` | 向いていること | ほかに書けるもの |
| --- | --- | --- |
| `table` | レコードを行に並べて、読み比べる | `fields` `sort` `limit` |
| `cards` | レコードを 1 件ずつ、写真も付けて見る | `fields` `sort` `limit` `image`（ファイルの項目） |
| `record` | 1 件の全体。請求書と明細、患者と来院など | どれかは `where` で。`with` `sort` `limit`（1。20 まで） |
| `feed` | 書かれたこと、起きたことを新しい順に。長い文章と写真も出る。日報や連絡など | `by`（日付か日時の項目） `fields` `limit` |
| `numbers` | 大きな数字をいくつか | `measures`（8 つまで） `unit` `than`（比べる相手） |
| `bars` | それぞれの多さ、月ごとの多さ | `by` `split` `measures`（1 つ） `unit` `sort` `limit` |
| `line` | 時とともに、どう動いたか | `by` `split` `measures`（同じ目盛りで 3 つまで） `unit` `limit` |
| `matrix` | 縦横の集計。店と月、担当と得意先など | `by`（行） `across`（列） `measures`（1 つ） `unit` `limit`（行の数） |
| `progress` | 目標のどこまで来たか。売れた席、使った予算、あるべき数に対する在庫など | `value`（数の項目） `goal`（数の項目か、数） `unit` `sort` `limit` |
| `board` | 何がどの段階にあるか。状態ごとに列ができる | `by`（選ぶ項目） `fields` `sort` `limit` |
| `calendar` | どの日に何があるか、月ごとに | `by`（日付か日時の項目） 何日も続くものは `to` か `until`。`color` `fields` |
| `week` | 1 週間を時刻で。予約、授業、シフトなど | `from` `to`（日時の項目。`to` がなければ、どれも 30 分） `color` `fields` |
| `gantt` | 時の上の棒。だれが、何が、いつふさがり、いつ空いているか。工事や案件の期間 | `from` と、`to` か `until`。`lane` `span` `color` `value` と `goal` `after` `fields` |

- `fields`: 先頭のものが、そのレコードの名前になる。書かなければ、名前にあたる項目と、短い項目をいくつか、見る人が読めるものから選ぶ。大事なものが分かっているときは、書くほうがよい。
- `measures`: 人が読む名前と、計算。書き方は `summarize` と同じで、`count()`、`sum(total)`、`avg(price * qty)`、`min(…)`、`max(…)`。書かなければ、件数を数える。
- `bars`、`line`、`matrix` の `by`: 項目か式。`month(day)`、`day`、`customer`、`state`、`weekday(day)` など。`product.group` のように、参照の先の項目でもよい。`line` には時が要る。`month(…)`、`year(…)`、`date(…)`、日付の項目、または、測った時刻ごとに出すなら日時の項目。レコードのない月や日も、並びに入る。
- `gantt`: `lane` は、棒がだれの、何のものか。部屋、車、人など。50 までなら、何も入っていないものも並ぶ。`lane` がなければ、レコードごとに 1 行になる。日付のとき、`to` は最後の日で、その日も含む。`until` は、また空く日。宿なら、客が発つ日。終わりのないレコードは、続いているものとして出る。`span` は、はじめに画面に出る長さで、`day`（時刻が要る）、`week`、`month`（5 週間）、`quarter`（3 か月）、`year`。見る人が変えられ、前後にも送れる。
- `gantt` の `value` と `goal`: 作業が進んだ所まで、棒を濃く塗る。`"value": "percent", "goal": 100` や `"value": "spent", "goal": "budget"` のように書く。`after` は、同じコレクションのレコードを指す項目で、先に終わっていなければならない作業を表す。そこから線が引かれる。
- `numbers` の `than`: 名前と条件を 1 組。`"than": { "先月": "month(day) == month(add(today(), -1, 'months'))" }` のように書く。`where` の代わりに使われるので、両方に共通の条件もここに書く。数字の下に、どれだけ増えたか減ったかが出る。始まったばかりの月は、まる 1 か月と比べると小さく見える。それが困るときは、同じ日数で比べる。
- `calendar` と `week` と `gantt` の `color`: 選ぶ項目。状態や種類など。
- `with`: レコードを出す表示なら、どれにも書ける。このレコードを参照しているコレクションを 4 つまで、`["lines", "payments"]` のように書く。レコードを開くと、その下に出る。選ぶなら、`{ "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }`。
- `bars` と `line` の `split`: 2 つ目の分けかた。`"by": "month(day)", "split": "shop"` のように書く。多いほうから 5 つに色が付く。棒は積み重なるので、`sum` か `count` で使う。
- `unit`: 数字の後ろに付くもの。全部に 1 つか、measure ごとに 1 つ。
- `limit`: 200 まで。時の `bars` と `line` は新しいほうから、ほかの `bars` は大きいほうから出る。`sort` を書けば、それに従う。
- `title` と `measures` の名前は、その人の言語で書く。

次のものは、書かなくても付く。設計図のラベル、参照の先の名前、人が読む形の日付と数、押すと出る 1 件のすべての項目、検索、列での並べ替え、グラフのもとの数字。レコードが `limit` より多いときは、検索はワークスペースに聞き、列での並べ替えはできない。

view は、見せるだけ。ボタンやフォーム、独自の見た目が要るときは、`html` でショートカットを作る。書き方は `shortcuts` に `guide: true`。
