# 設計図の書き方

設計図は、店のすべてを表す 1 つの JSON。データの形、業務の決まり、できる操作、誰に何を任せるかを書く。
書いた操作は、登録の手間なく HTTP、MCP、CLI のすべてに現れる。

```json
{
  "name": "体験予約の店",
  "description": "体験の開催回と予約",
  "timezone": "Asia/Tokyo",
  "collections": {}, "actions": {}, "roles": {}, "hooks": {}, "jobs": {}, "pages": {}
}
```

名前は英小文字、数字、`_`。人に見せる名前は `label`、AI への説明は `description` に書く。
`description` には、値からは読み取れないこと（符号の向き、書き方の決まり、してはいけないこと）を書く。

## collections: データの形と決まり

```json
"sessions": {
  "label": "開催回",
  "sort": "startsAt",
  "fields": {
    "title": { "type": "text", "required": true, "maxLength": 80 },
    "startsAt": { "type": "datetime", "required": true },
    "capacity": { "type": "number", "integer": true, "min": 1, "required": true },
    "booked": { "type": "rollup", "from": "bookings", "via": "session", "op": "sum", "field": "seats", "where": "state != 'cancelled'" },
    "left": { "type": "formula", "expr": "capacity - booked" }
  },
  "rules": [{ "check": "left >= 0", "message": "満席です" }]
}
```

| 型 | 値 | 設定 |
|---|---|---|
| `text` `markdown` | 文字列 | `maxLength` `pattern`（全体に一致する正規表現） |
| `number` | 数値 | `integer` `min` `max` |
| `boolean` | true / false | |
| `date` | `2026-12-23` | |
| `datetime` | ISO 8601。UTC で保存する | |
| `select` | 選択肢の 1 つ | `options` `labels`（`{"draft": "下書き"}` のような表示名） `multiple` |
| `ref` | 他のレコードの id | `to` `multiple` |
| `member` | メンバーの id | |
| `file` | ファイルの id | `accept`（`image/*` `.pdf` など） `multiple` |
| `list` | 小さな行の並び（注文の明細など） | `fields` |
| `json` | 自由な JSON | |
| `formula` | 他の項目から計算する | `expr` |
| `rollup` | 自分を参照している行を集計する | `from` `via`（相手側の ref） `op`（count sum min max） `field` `where` |

どの項目にも付けられるもの: `label` `description` `required` `default`（値か `"=式"`） `unique` `locked`。

- **`locked`** の項目は、誰も直接は書き換えられない。操作（actions）だけが変えられる。状態、承認者、確定した金額に付ける。
- **変わり続ける数は、保存せずに集計する。** 残席、在庫、残高は `rollup` にする。書き忘れや二重の返却が起きない。
- **`rules`** は、書き込みの最後に必ず確かめる。書いた行だけでなく、その行を集計している親の決まりも確かめる。だから、予約を 1 件足すだけで、開催回の `left >= 0` が守られる。
- 空の項目を含む比較は「真ではない」ので、断られる。空を許すなら `end == null or end > start` と書く。
- `unique` は、複数の項目の組にも使える: コレクションに `"unique": [["session", "email"]]`。
- 自動で付く項目: `id` `version` `createdAt` `createdBy` `updatedAt` `updatedBy`。

## actions: 業務の操作

「予約を取り消す」のような意味のある操作。途中で 1 つでも断られたら、全部なかったことになる。

```json
"ship": {
  "label": "出荷する",
  "input": {
    "customer": { "type": "text", "required": true },
    "lines": { "type": "list", "required": true, "fields": {
      "product": { "type": "ref", "to": "products", "required": true },
      "qty": { "type": "number", "integer": true, "min": 1, "required": true } } }
  },
  "steps": [
    { "create": "orders", "as": "order", "set": { "customer": "=input.customer" } },
    { "each": "input.lines", "create": "moves", "set": { "product": "=item.product", "qty": "=-item.qty", "order": "=order.id" } }
  ]
}
```

- `on`: 対象のコレクション。付けると、呼ぶときに `id` が要る。`require` と `set` の中では、項目名だけで対象の値を書ける。
- `ask`: 人に確かめる条件。`"ask": "input.refund > 5000"` と書くと、その条件のときだけ止まる。`true` なら毎回。役割によらず、番頭にも効く。店の人が「こういうときは聞いて」と言ったら、ここに書く。言われていないのに付けない。
- `input`: 受け取る値。形は fields と同じ。
- `require`: 実行してよい条件。`{ "check": 式, "message": 断る理由 }`。
- `steps`: 上から順に行う。`if` を付けると、その条件のときだけ行う。

| 手順 | 書き方 |
|---|---|
| 対象を変える | `{ "set": { "state": "cancelled", "cancelledAt": "=now()" } }` |
| 作る | `{ "create": "orders", "as": "order", "set": {…} }`（`as` の名前を、後の手順で `order.id` のように使える） |
| ほかの行を変える | `{ "update": "tasks", "where": "project == target.id", "set": {…} }` |
| 消す | `{ "delete": true }` か `{ "delete": "moves", "where": "order == target.id" }` |
| 明細の数だけ繰り返す | `"each": "input.lines"` を足し、`item.` で読む |

**`set` の値は、`=` で始めると式、それ以外はそのままの値になる。** 条件（`check` `where` `if` `when` `ask` `expr`）は、いつも式なので `=` を付けない。

## 式

- 比べる: `==` `!=` `<` `<=` `>` `>=` `in ['a', 'b']`。つなぐ: `and` `or` `not`。計算: `+ - * / %`。文字をつなぐ: `&`
- 文字は `'` で囲む。空は `null`。
- 参照はたどれる: `session.title`、`order.customer.name`
- 使える名前: 項目名、`actor.id` `actor.role`、`input.…`、`target.…`（操作の対象）、`item.…`（繰り返しの 1 行）
- 関数: `now('-2d')` `today('+1d')` `date(x)` `month(x)` `year(x)` `add(x, 3, 'days')` `days(a, b)` `if(c, a, b)` `coalesce(a, b)` `min` `max` `empty` `len` `lower` `upper` `trim` `abs` `round` `floor` `contains(a, b)` `startsWith(a, b)` `has(複数の項目, 値)`

## roles: 誰に何を任せるか

```json
"staff": {
  "label": "受付",
  "can": {
    "sessions": "read",
    "bookings": {
      "read": true,
      "update": { "where": "createdBy == actor.id", "fields": ["name", "note"] },
      "delete": "ask"
    }
  },
  "run": { "confirm_booking": true, "cancel_booking": true },
  "limit": "60/minute"
}
```

| 書き方 | 意味 |
|---|---|
| `true` | 任せる |
| 書かない / `false` | できない。名前も見えない |
| `"ask"` | 伺う。人が認めるまで実行しない |
| `{ "ask": 式 }` | 式が真のときだけ伺う |
| `{ "where": 式 }` | その条件に合う行だけ。変えた後も条件に合っている必要がある |
| `{ "fields": [...] }` | その項目だけ |

- コレクションには `true`（全部） `"read"` も書ける。`"*"` は、名前を書いていないものすべて。
- `approve`: 伺いを認められる（`true` か、コレクションと操作の名前の配列）。人だけに効く。
- `journal`: 帳簿を見られる。`undo`: 自分の取引を取り消せる。`upload`: ファイルを送れる。
- `public` という役割を書くと、鍵のない人（サイトの訪問者）にも、その範囲だけが開く。書かなければ、鍵のない人は何もできない。書き込みは、`limit` がなければ 1 分 30 回まで。
- `owner`（持ち主）と `banto`（番頭の AI）は最初からある。番頭は何でもできる。止まるのは、操作に `ask` を付けたときと、下の「変えるとき」に挙げたもの、完全な消去（purge）、人と鍵の変更だけ。

**お知らせの公開** は、特別な機能ではなく、行の条件で書く: `public` の `read` に `"where": "state == 'published' and publishAt <= now()"`。予約公開も、これだけで動く。

## hooks: 外への通知

```json
"tell_slack": {
  "on": ["inquiries.create", "ask.create", "run.cancel_booking"],
  "when": "contains(message, '至急')",
  "url": "$SLACK_URL",
  "body": { "text": "='問い合わせ: ' & name" }
}
```

`url` を `$名前` にすると、環境変数から読む。鍵を含む URL は、必ずこう書く。`body` を省くと、出来事の種類と id だけを送る。
項目名を使えるのは、`on` がすべて同じコレクションの出来事のとき。失敗したら、間隔を空けて 8 回まで送り直す。
`ask.create` では `ask.id` `ask.title` `ask.reason` `ask.url` を使える。`ask.url` は、確認のページのリンク。

## jobs: 定期実行

```json
"expire": { "every": "1h", "run": "cancel_booking", "where": "state == 'requested' and createdAt < now('-2d')" }
```

条件に合う行に、1 件ずつ操作を行う。間隔は `15m` `1h` `1d` のように書く。

## pages: サイトのページ

店の URL で、そのままサイトとして出る。HTML はサーバーで描くので、検索エンジンや共有の画面にも載る。

```json
"*": { "html": "<style>…</style><header>店の名前</header><main>{content}</main>" },
"/": { "title": "お知らせ", "html": "<h1>お知らせ</h1><ul data-banto='news' data-limit='20'><template><li><time>{publishAt|date}</time> <a href='/news/{id}'>{title}</a></li></template><li data-empty>まだありません</li></ul>" },
"/news/{id}": { "of": "news", "title": "{title}", "description": "{body|excerpt}", "image": "{image|file}",
  "html": "<h1>{title}</h1><img data-if='image' src='{image|file}' alt=''><div data-html='body'></div>" },
"/contact": { "title": "お問い合わせ", "html": "<form data-banto-create='inquiries' data-done='送りました'><input name='name' required><button>送る</button><p data-message></p></form>" },
"/feed.xml": { "feed": "news", "title": "お知らせ", "item": "title", "body": "body", "date": "publishAt", "link": "/news/{id}" }
```

- **見えるのは、`public` の役割に読ませたものだけ。** 見えないデータを使うと、`plan` と `apply` の `notes` で知らせる。
- `*` は全体の枠。`{content}` に各ページが入る。`<style>` はここに書く。枠もスタイルも書かなければ、標準の見た目になる。
- `of` を付けた `/news/{id}` は、1 件のページ。`{slug}` のように、ほかの項目でも選べる（`unique` を付けておく）。
- 一覧は `data-banto="コレクション"` と、その直下の `<template>`。`data-where` `data-sort` `data-limit` で絞る。1 件のページの中では、`data-where="session == {id}"` のように、その 1 件の値を条件に使える。`data-id="?id"` は、URL の `?id=` の 1 件。
- `{項目}` は文字として入る。`|date` `|datetime` `|time` `|number` `|file`（ファイルの URL） `|excerpt`（はじめの 120 文字）で形を変える。参照は `{session.title}` のように 1 つたどれる。Markdown は `data-html="項目"` で入れる。`data-if="項目"` は、空なら要素ごと消える。
- フォームは `data-banto-run="操作"` か `data-banto-create="コレクション"`。結果は `data-message` の要素に出る。
- 共有用の情報（OGP）、canonical、`/sitemap.xml`、`/robots.txt` は自動で付く。載せたくないページは `"noindex": true`。見つからないときのページは `/404`。
- 写真は `upload` で送り、`/files/<id>` で使う。ページや公開中の本文に書いたものだけが、訪問者に見える。
- ページのスクリプトは、店の本体から切り離した場所で動く。`localStorage` と Cookie は使えない。
- 直すときは、`blueprint` に `path: "pages./news"` を渡して、その 1 ページだけを読む。`"ask": true` を付けたページは、次に変えるとき、人に確かめる。

## 変えるとき

1. `plan` に、変える所だけを `patch` で渡す。`null` を書いた場所は消える。
2. `misfits` に、新しい形に合わない既存のデータが出る。変更は止まらないが、その行を次に書くときに直す必要がある。
3. `apply` する。項目、決まり、操作を足すのも変えるのも、そのまま通る。人に確かめるのは、次のものを含むときだけ。
   - 役割の変更と、`public` を開くこと。`public` 以外の新しい役割を足すだけなら、そのまま通る
   - `hooks` を足す、変える
   - `"ask": true` を付けたページの変更
   - `ask` の付いた操作の変更と、その操作だけが書く `locked` の項目に触れる変更（すり抜けを防ぐため）

- 改名は `rename` を使う: `{ "rename": { "customers.tel": "phone" } }`。値も帳簿もついてくる。式の中の古い名前は、同じ `patch` で直す。
- 項目やコレクションを消しても、値は残る。書き戻せば、また読める。前の版には `{ "revision": 3 }` で戻せる。
