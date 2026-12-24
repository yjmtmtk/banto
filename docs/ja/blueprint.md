# 設計図の書き方

[English](../blueprint.md)（AI が読むのは英語版です）

設計図は、ワークスペースのすべてを表す 1 つの JSON。データの形、業務の決まり、できる操作、誰に何を任せるかを書く。
書いた操作は、登録の手間なく HTTP、MCP、CLI のすべてに現れる。

```json
{
  "name": "体験予約の店",
  "description": "体験の開催回と予約",
  "timezone": "Asia/Tokyo",
  "collections": {}, "actions": {}, "roles": {}, "hooks": {},
  "jobs": {}, "when": {}, "inbox": {}, "plugins": {}
}
```

名前は英字、数字、`_`。コレクション、操作、役割の名前は、`quote_lines` のように小文字だけ。人に見せる名前は `label`、AI への説明は `description` に書く。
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
| `file` | ファイルの id | `accept`（一覧で書く。`["image/*", ".pdf"]`） `multiple` |
| `list` | 小さな行の並び（注文の明細など）。式では、足したり、いちばん安いものを探したりできない。それが要るなら、別のコレクションにして `rollup` を使う | `fields` |
| `json` | 自由な JSON | |
| `formula` | 他の項目から計算する | `expr` |
| `rollup` | 自分を参照している行を集計する | `from` `via`（相手側の ref） `op`（count sum min max） `field` `where` |

どの項目にも付けられるもの: `label` `description` `required` `default`（値か `"=式"`） `unique` `locked`。`返金額（円）` のように表示名に単位を書くと、数の後ろに付けて見せる。

確認の画面などで記録を呼ぶ名前は、値の入っている最初の `text` の項目になる。通貨や単位より前に、名前や、人が知っている番号を書く。

- `default` には、同じ記録のほかの項目を使える。`"price": { "default": "=product.price", "locked": true }` と書くと、その日の単価が残り、後で値段を変えても、前の注文は変わらない。初期値は、項目の並びに関係なく、必要な順に計算される。記録に対する操作では、入力の `default` にその記録の項目を使える: `"refund": { "default": "=amount" }`。
- **`locked`** の項目は、誰も直接は書き換えられない。操作（actions）だけが変えられる。状態、承認者、確定した金額に付ける。
- **変わり続ける数は、保存せずに集計する。** 残席、在庫、残高は `rollup` にする。書き忘れや二重の返却が起きない。
- **`rules`** は、書き込みの最後に必ず確かめる。書いた行だけでなく、その行を集計している親の決まりも確かめる。だから、予約を 1 件足すだけで、開催回の `left >= 0` が守られる。
- 空の項目を `<` `<=` `>` `>=` で比べると「真ではない」ので、その記録は断られる。`==` と `!=` は、空も 1 つの値として比べる。空どうしは等しいので、`home == away` は、まだ行っていない試合も引き分けに数える。`home != null` を加える。空を許すなら `end == null or end > start` と書く。
- `ask`: 人に確かめる条件。`"ask": { "delete": true, "update": "before.price != price" }` と書くと、どの操作を通っても、番頭にも効く。`before.項目` は、変える前の値。`before.customer.credit` のように参照の先まで読むと、変える前に指していた記録の、今の値になる。
- **`multiple` の付いた `ref`** は、記事のタグのような、ただ属するだけのつながりに向く。`has(tags, 'tag_…')` で探せて、`"via": "tags"` の `rollup` でタグごとに数えられる。数量、値段、日付のように、組み合わせそのものに書くことがあるなら、注文の明細のように、2 つの `ref` を持つコレクションを間に作る。
- `unique` は、複数の項目の組にも使える。コレクションに書く。「同じ人は、同じ回を 2 度予約できない」なら `"unique": [{ "fields": ["session", "person"], "where": "state != 'cancelled'", "message": "もう予約があります" }]`。条件が要らなければ `[["session", "person"]]` だけでよい。何度も来る人は、人のコレクションを作って `ref` にする。手で打った名前は、なかなか同じにならない。文字はそのまま比べ、どれかの項目が空の記録は比べない。
- `noOverlap` は、2 つのレコードが同じ時間を取るのを防ぐ: `"noOverlap": [{ "by": ["room"], "from": "startsAt", "to": "endsAt", "where": "state != 'cancelled'", "message": "その時間は埋まっています" }]`。部屋、機材、車、勤務、担当者ごとの予約などに使う。`to` は計算の項目でもよいので、長さで決めることもできる: `"endsAt": { "type": "formula", "expr": "add(startsAt, minutes, 'minutes')" }`。前の終わりと次の始まりは同じでよい。`to` が空なら「まだ終わっていない」とみなし、始まりから先をすべて取る。だから、退勤前の二重の出勤も断られる。`from` が空のレコードは、まだ予定の決まっていない訪問などとみなし、時間を取らない。すべてを対象にするなら、`from` を `required` にする。`by` を書かなければ、コレクション全体で重ならない。
- **同じ種類がいくつもあるもの**（同じ型の部屋が 5 つ、自転車が 12 台など）は、`noOverlap` に `"max"` を足す。数か、`by` の項目を使う式を書く。`"noOverlap": [{ "by": ["kind"], "from": "arrives", "to": "leaves", "max": "kind.count", "amount": "rooms", "message": "満室です" }]`。いちばん混む瞬間で数える。後から数を減らしても、すでにある記録はそのまま残り、使う時間と数を増やさない限り、ほかの項目も直せる。減らしたときは、はみ出した記録がないか探す。`amount` は、1 件がいくつ使うかを持つ数の項目。書かなければ 1 つ。`max` を使うときの `to` は、計算ではなく保存する項目にする。`"=add(startsAt, minutes, 'minutes')"` のような `default` を付け、開始を動かす操作で一緒に直す。
- **休みの日**は記録として持ち、決まりの中で指す。`"closed": { "in": "closures", "from": "first", "to": "last", "message": "休業日です" }`。その間の予約は断られ、`free_time` も空いていると答えない。日付の項目なら、最初の日も最後の日も休み。`to` が空なら、その 1 日だけ。`closures` に `by` と同じ名前の項目（`stylist` など）があれば、誰の休みかを表し、空なら全員の休み。すでにある予約はそのまま残り、内容の変更も短くすることもできるので、休みを足したときは、重なる予約を探す。
- **いつ空いているか**は、同じ決まりから `free_time` が答える: `{ "collection": "stays", "from": "2027-05-01", "to": "2027-05-31", "length": "2d" }`。`by` で、どの部屋や人かを指定する。1 つ省くと、全部の部屋や人を調べる。`hours` を付けると営業時間の中だけになる。`to` が日付なら、その日も含む。答えの `to` は空きの終わりで、日付なら、次に埋まっている最初の日になる。予約の一覧から自分で計算しない。
- **1 ずつ増える番号**（請求書の番号など）は、番号の系列を 1 件のレコードにして最後の番号を持たせ、次の番号を `default` で取る。`"series": { "fields": { "last": { "type": "rollup", "from": "invoices", "via": "series", "op": "max", "field": "no" } } }` とし、`invoices` には `"no": { "type": "number", "default": "=coalesce(series.last, 0) + 1", "unique": true, "locked": true }` を置く。削除すると番号が戻って使い直されるので、請求書の取り消しは状態で表す。
- **後から「あの日の時点」を聞かれる数**（月末の在庫など）は、1 つの数を上書きしない。増減を 1 件ずつ、日付を付けて記録する。`moves` に `item`、`qty`（出るときはマイナス）、`on` を持たせ、今の在庫は `rollup` で出す。過去の在庫は、`summarize` に `"where": "on <= '2026-11-30'"`、`"group": ["item"]`、`"measures": { "stock": "sum(qty)" }` を渡せば出る。値段は、いつからの値段かを `from` に入れて 1 件ずつ残し、いちばん新しいものを取る: `"where": "item == 'item_…' and from <= '2026-11-30'"`、`"sort": "-from"`、`"limit": 1`。
- **税の入る金額**は、1 枚の請求書につき、税率ごとに 1 回だけ丸める。明細ごとには丸めない。明細はそのまま持ち、`rollup` で合計し、合計に `round()` を使う。
- **小数**は、紙の上で計算したとおりになる。`0.1 + 0.2` は `0.3` なので、1 円や 1 セントまで払い終わっていれば `paid >= total` は成り立つ。結果は 15 桁まで、足し算と引き算の結果は小数点以下 8 桁まで。`sum` の `rollup` は、1 つずつの値を小数点以下 8 桁にしてから足す。1,000 兆以上の値が混じると、合計は空になる。
- `sort` は一覧のふだんの並び順で、索引が付く。新しい順は `-startsAt` と書く。参照、メンバー、`select` で絞ってこの順に並べる一覧は、何もしなくても速い。それ以外の項目や並び順を、数千件以上あるコレクションで、ページやプログラムが何度も使うなら、そう書く: `"index": [["group", "code"], ["category", "-publishedAt"]]`。はじめに `==` で比べる項目、次に並び順。8 つまで。1 つごとに、書き込みが少し遅くなる。
- `"single": true` は、1 件しかないもの（営業時間、LP の文章、店の設定など）に付ける。記録は `create` で作る。2 件目は断られ、`get` `update` `history` と、それを対象にした操作では `id` が要らない。ページでは、`<template>` の入った `data-banto="hours"` で出せる。
- `find` の `search` は、読む人に見える文字の項目すべてから、言葉の一部を探す。`markdown` の項目があるコレクションには、そのための索引が付く。日本語の短い言葉にも効く。短いレコードがとても多いコレクションには `"search": true` で付け、要らなければ `false` にする。
- **Markdown** は、書いたまま保存する。HTML になるのは、読むときに `html: true` を付けたときと、ページで `data-html` を使ったとき。書き方は CommonMark に従い、表（`:--` `:-:` `--:` で列を揃える）、`~~取り消し線~~`、チェックリスト（`- [ ]` と `- [x]`。表示だけで、押しても変わらない）も使える。改行は、そのまま改行になる。`**「重要」**です` のように、かっこの隣でも太字になる。URL は、そのまま書けばリンクになり、日本語の手前で終わる。日本語を含む URL は、`<https://…>` か `[名前](https://…)` と書く。直接書いた HTML は、文字のまま表示される。リンクは、http、https、mailto、tel と、同じサイトの中だけが有効。だから、公開フォームから届いた文章も安全に表示できる。脚注と動画の埋め込みはないので、動画はリンクで置く。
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
- `ask`: 人に確かめる条件。`"ask": "input.refund > 5000"` と書くと、その条件のときだけ止まる。`true` なら毎回。役割によらず、番頭にも効く。使う人が「こういうときは聞いて」と言ったら、ここに書く。言われていないのに付けない。条件に要る値がなくて答えが空になるときは、人に確かめる。
- `faceId`: `true` なら、この操作の確認は、会話の中では済ませず、毎回、端末で本人を確かめる。`ask` と一緒に使う。コレクションにも書ける。「これだけは毎回 Face ID で」と言われたら付ける。高額の支払いのように、重くて外に及ぶことを「聞いて」と言われたときは、`ask` と一緒にこれも付け、付けたことを伝える。ほかのものは、本人の確認が効いている間なら、答えるだけで通る（「会話の中の確認」を見る）。
- `approver`: 持ち主のほかに、承認できるただ 1 人を決める。`"=target.staff.team.head"` なら、申請した人の課の課長。メンバーの id や役割の名前でもよい（同じ名前の役割があれば、役割を指す）。`ask` と一緒に使い、コレクションにも書ける（そこでは `target.` を付けない）。その人の役割に、承認する権限は要らない。自分の申請は、だれも自分で承認できない。名前が出た人が申請した本人のとき、辞めていたとき、決まっていないときは、持ち主だけが承認できる。名前は、変える前の記録から読む。担当を自分に替えても、自分が承認する人にはならない。だれになるかは、申請した時点で決まる。待っている間に課長が替わっても、前の課長と持ち主のままなので、新しい課長に頼むなら申請し直す。承認したものを取り消すときも、同じ人に確かめる。申請する人が書き換えられない記録から取ること。`approver` がなければ、役割の `approve` で決まる。
- `input`: 受け取る値。形は fields と同じ。
- `require`: 実行してよい条件。`{ "check": 式, "message": 断る理由 }`。
- `steps`: 上から順に行う。`if` を付けると、その条件のときだけ行う。

| 手順 | 書き方 |
|---|---|
| 対象を変える | `{ "set": { "state": "cancelled", "cancelledAt": "=now()" } }` |
| 作る | `{ "create": "orders", "as": "order", "set": {…} }`（`as` の名前を、後の手順で `order.id` のように使える） |
| ほかの行を変える | `{ "update": "tasks", "where": "project == target.id", "set": {…} }` |
| 消す | `{ "delete": true }` か `{ "delete": "moves", "where": "order == target.id" }` |
| なければ作る | `{ "create": "customers", "as": "customer", "unless": "email == input.email", "set": {…} }`。合うものがあれば何も作らず、`customer` はその 1 件（いくつもあれば `sort` の順で最初）になる |
| 探す | `{ "find": "repairs", "where": "code == input.code", "as": "repair", "message": "この番号の修理はありません" }`。合うもののうち、ここに書いた `sort` の順で最初の 1 件を使う。書かなければコレクションの `sort` の順、それもなければ、いちばん古いもの。値段の表を `"sort": "-since"` で探せば、いちばん新しい値段になる。`message` を書かなければ、なくても先へ進み、`repair.id` は空になる |
| 条件が合うときだけ | `"if": "input.total > 10000"` を足す。飛ばした手順の `as` の名前は、後の手順では空になる。`order.id != null` で、動いたかどうかがわかる |
| 人に知らせる | `{ "tell": "owner", "title": "='家賃の遅れ: ' & target.tenant.name", "once": "=target.id" }` で、その人の携帯に知らせが届く。「人に知らせる」を参照 |
| 明細の数だけ繰り返す | `"each": "input.lines"` を足し、`item.` で読む。レコードが持つ明細 `target.lines` や、参照先の明細（商品の部品表など）`input.product.parts` でもよい |
| 日の数だけ繰り返す | `"each": "days(input.from, input.to)"`。最初の日から、最後の日の前日まで（宿泊の各泊）、`item.date` と `item.number`（1 から）で読む。最後の日も含めるなら `days(input.from, add(input.to, 1, 'days'))` |
| 条件に合うレコードの数だけ繰り返す | `{ "each": { "from": "members", "where": "active" }, "create": "bills", "unless": "member == item.id and month == input.month", "set": { "member": "=item.id", "month": "=input.month", "amount": "=item.fee" } }` で、全員分の請求を一度に作る。`item.` では、計算項目もふくめてどの項目も読め、参照もたどれる。順番はここに書いた `sort`、なければコレクションの `sort`。`unless` を付けておけば、もう一度動かしても二重にならない |

- 入力の名前に `id` `version` `reason` `requestId` `preview` は使えない。どの操作も、初めからこれを受け取るため。操作の名前にも、`find` や `update` のような標準の操作の名前は使えない。1 つの手順で扱えるほかのレコードは 1,000 件まで。超えるときは断り、一部だけを行うことはない。
- レコード自身を削除した手順の後では、`target.` は空になる。後で使う値は、削除より前の手順で使う。
- `answer`: 実行した人に返す答え。手順の後で計算する。`"answer": { "state": "=repair.state", "ready": "=repair.readyOn" }`。読む権限のない訪問者が、受け取った番号で状態を確かめる、といったことに使う。ここに書いたものは相手に見えるので、見せるものだけを書く。

**`set` と `answer` の値は、`=` で始めると式、それ以外はそのままの値になる。** 条件（`check` `where` `if` `when` `ask` `expr`）は、いつも式なので `=` を付けない。

## 式

- 比べる: `==` `!=` `<` `<=` `>` `>=` `in ['a', 'b']` `not in ['a', 'b']`。つなぐ: `and` `or` `not`。計算: `+ - * / %`。文字をつなぐ: `&`（空は、文字がないものとして扱う）
- 文字は `'` で囲む。空は `null`。
- 参照はたどれる: `session.title`、`order.customer.name`
- 使える名前: 項目名、`actor.id` `actor.name` `actor.role`、`input.…`、`target.…`（操作の対象）、`item.…`（繰り返しの 1 行）
- 関数: `now('-2d')` `today('+1d')` `date(x)` `time(x)`（09:30 の形）`month(x)` `year(x)` `weekday(x)`（1 が月曜、7 が日曜）`add(x, 3, 'days')` `days(a, b)` `if(c, a, b)` `coalesce(a, b)` `min` `max` `empty` `len` `lower` `upper` `trim` `abs` `round` `floor` `contains(a, b)` `startsWith(a, b)` `replace(x, '-', '')` `has(複数の項目, 値)`
- 時刻は、項目に書くときと同じように書ける。`startsAt < '2027-06-03 20:00'` は、ワークスペースの時間帯で読む。日付と日時を比べると、日付はその日の始まりとして扱うので、`startsAt >= today()` は今日の 0 時から。時刻として読めない文字は断る。
- 日付や日時に `+` と `-` は使えない。間を数えるのは `days(from, to)`。日付どうしは整数、日時どうしは端数も付くので、時間数は `days(startsAt, endsAt) * 24` になる。
- 日付に時間や分を足すと、ワークスペースの時間帯の 0 時から数えた日時になる。営業時間は、次のように書く: `"rules": [{ "check": "startsAt >= add(date(startsAt), 9, 'hours') and endsAt <= add(date(startsAt), 18, 'hours')", "message": "営業時間は 9 時から 18 時です" }]`。

`ask` に書いた `input.refund > 5000` のような簡単な条件は、項目の表示名を使って、人に言葉で見せる。ほかの条件は、書いたまま見せる。だから、`ask` にはなるべく簡単な条件を書く。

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
| `{ "fields": [...] }` | その項目だけ。`createdBy` `createdAt` なども、使わせるなら書く（「今日、自分が入れた分は」と聞く人のため、など） |

- コレクションには `true`（全部） `"read"` も書ける。`"*"` は、名前を書いていないものすべて。
- `approve`: 伺いを認められる（`true` か、コレクションと操作の名前の配列）。配列には、依頼が触れるものをすべて書く。操作なら、その名前と、変えるコレクションの全部。人だけに効く。人、鍵、設計図の変更は、ここに何と書いても、持ち主だけが認める。
- `noOverlap` のあるコレクションに `"free": true` と書くと、予約を読めない役割も `free_time` で空きを聞ける: 予約する訪問者なら `"can": { "stays": { "free": true } }`。返るのは時間と数だけ。
- 役割の見え方を確かめるには、持ち主と番頭が `describe` `find` `get` `summarize` `free_time` `history` `journal` に `"as": "<メンバーの id>"` を付ける。訪問者なら `"as": "public"`。その人が受け取る答えが、そのまま返る。`create` `update` `delete` `restore` と操作に付けると、試すだけで保存しない。その人にできるか、何が変わるか、断られるならその人に出る言葉が分かる。人に使わせるときは、役割ごとにこれで確かめる。
- `journal`: 帳簿を見られる。見えるのは、もともと読める種類、記録、項目の分だけ。変更の理由は、隠した項目が一緒に変わっていないときだけ見える。`undo`: 自分の取引を取り消せる。`upload`: ファイルを送れる。`"50mb"` のように書くと、1 つの大きさの上限になる。
- `shortcuts`: ほかの人のダッシュボードに、伺いなしでショートカットを置ける。届く役割を `["staff"]` のように並べる。`true` なら、持ち主のほかのすべての役割。ほかの人が、この役割に共用したいと言ってきたときも、この人が決める。`approve` には含まれない。手引きは [shortcuts](guides/shortcuts.md)。
- `public` という役割を書くと、鍵のない人（サイトの訪問者）にも、その範囲だけが開く。書かなければ、鍵のない人は何もできない。書き込みは、`limit` がなければ 1 分 30 回まで。フォームをボットから守るときや、決まった場所からだけ受けるときは、[フォームを守る](plugins/site.md#フォームを守る)を見る。大きなコレクションに `contains()` をいくつも並べるなど、全員を待たせる問い合わせは断る。言葉を探すなら、件数が多くても `search` が速い。
- `owner`（持ち主）と `banto`（番頭の AI）は最初からある。番頭は何でもできる。役割に付けた `ask` は、その役割にだけ効き、番頭には効かない。番頭が止まるのは、操作かコレクションに `ask` を付けたときと、下の「変えるとき」に挙げたもの、完全な消去（purge）、人と鍵の変更だけ。

**会話の中の確認** は、はじめに 1 度、端末で本人を確かめた接続でだけ使える。最後に人が答えてから `"session": "8h"`、確かめてから長くても `"sessionMax": "24h"` で終わる（どちらも設計図のいちばん上に書き、これが既定）。`"session": "0m"` なら、毎回端末で確かめる。延ばすときは、端末での確認が要る。ダッシュボードでも同じ時間が効き、端末で開いた人は、そこでの確認を押すだけで決められる。完全に消すこと、鍵、招待、`faceId` のあるものは、毎回端末で確かめる。

**書き込みの上限** は、鍵ごとではなく役割ごとに `limit` で決め、1 人ずつ数える。`limit` のない AI やプログラムには、番頭も含めて、暴走の歯止めとして 1 時間 1000 回の上限がかかる（まとめて 500 件作っても 1 回）。変えるときは、設計図のいちばん上に `"agentLimit": "3000/hour"` と書く。増やすときだけ、人に確かめる。人の書き込みに、この上限はない。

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

`url` を `$名前` にすると、環境変数から読む。名前は `BANTO_` で始められない。鍵を含む URL は、必ずこう書く。`body` を省くと、出来事の種類と id だけを送る。
項目名を使えるのは、`on` がすべて同じコレクションの出来事のとき。失敗したら、間隔を空けて 8 回まで送り直す。
`ask.create` では `ask.id` `ask.title` `ask.reason` `ask.url` を使える。`ask.url` は、確認のページのリンク。

## 人に知らせる

「…になったら教えて」と頼まれたら、`tell` の手順で、その人が登録した携帯に知らせを送る。頼まれたものだけを作る。

```json
"actions": {
  "rent_late": { "on": "bills", "steps": [{ "tell": "owner", "title": "='家賃の遅れ: ' & target.tenant.name", "text": "='期日 ' & target.due", "once": "=target.id" }] },
  "too_hot":   { "on": "ovens", "steps": [{ "tell": "owner", "title": "=target.name & ' が ' & target.temp & ' 度です'" }] },
  "next_day":  { "steps": [{ "tell": "owner", "title": "明日の予約",
                 "list": { "from": "visits", "where": "date(startsAt) == today('+1d')", "sort": "startsAt", "line": "=time(startsAt) & ' ' & patient.name" } }] }
},
"jobs": { "rent_late": { "at": "09:00", "run": "rent_late", "where": "not paid and days(due, today()) >= 5" },
          "next_day":  { "at": "17:00", "run": "next_day" } },
"when": { "too_hot": { "on": "ovens.update", "if": "temp > 200 and before.temp <= 200", "run": "too_hot" } }
```

- `tell` に書くのは、メンバーの id、役割（その役割の全員）、または `=staff.account` のように id を返す式。持ち主以外に知らせるものは、本人が読めない内容を見せることがあるので、設計図を変えるときに 1 度だけ人に確かめる。
- **`once`** の値が同じ知らせは、仕事が何度動いても、同じ人に 1 度しか届かない。繰り返すものには期間を入れる: `"=target.id & month(today())"`。`before` と比べる条件にすれば、境を越えたときだけ知らせる。
- `list` は、記録 1 件につき 1 行を、コレクションの `sort` か、ここに書いた `sort` の順で並べる。50 行まで。1 件も無ければ、知らせは出ない。
- `"hidden": true` にすると、ロック画面に中身を出さない。知らせがあることだけを出し、本人の確認の後に見せる。健康やお金のことなどに使う。
- 知らせは変更の一部。変更が断られたときや、試しただけのときは、誰にも届かない。すでに出た知らせは、取り消しても戻せない。だから `undo` は、それを `alreadyTold` に並べて答える。
- **携帯での準備は 1 度だけ:** 本人がワークスペースの `/notify` を開き、「受け取る」を押す。リンクは `messages` の `phones.turnOn` にある。iPhone と iPad は iOS 16.4 以上で、ページをホーム画面に置く必要がある（やり方はページに出る）。携帯からワークスペースを開けることが条件なので、パソコンの中だけで動かしているときは、そのパソコンにしか届かない。
- 電源が切れていた携帯には、3 日以内なら、つながったときに届く。どの携帯にも届かなかったときは、AI あての伝言に残り、中身は `messages` で見られる。`retry` でもう一度送る。1 人に 1 時間 30 件を超えた分は、題名を並べた 1 件にまとめて届く（多くても 1 時間に 1 度）。
- 人の確認を待つ依頼ができると、認められる人のうち、知らせを受け取る設定にした人の携帯に届く。何も書かなくてよい。本人や番頭が会話の中で出した依頼では鳴らない。続けて出たものは 1 件にまとめ、多くても 10 分に 1 度。
- `preview` の `notices` に、その操作と、それに続いて動くものが、誰に何を知らせるかが出る。

## ひとりでに動くもの

誰かが頼まなくても操作を動かすきっかけは 3 つある。時刻（`jobs`）、変更（`when`）、ほかのサービスからの知らせ（`inbox`）。どれも `run` に操作を 1 つ書き、`input` で値を渡せる。`=` で始まる文字は式になる。
何をするか、条件、`ask` は、操作の側に 1 か所だけ書く。`ask` はここでも効き、人が「はい」と言うまで何も起きない。ひとりでに動く分だけ通したいなら、条件に書く: `"ask": "actor.role != 'system' and total > 10000"`。

### jobs: 決まった時刻に

```json
"expire":  { "every": "1h", "run": "cancel_booking", "where": "state == 'requested' and createdAt < now('-2d')" },
"remind":  { "at": "09:00", "days": "mon-fri", "run": "send_reminder", "where": "date(startsAt) == today()", "missed": "2h" },
"fees":    { "at": "09:00", "days": "1", "run": "charge", "where": "active", "input": { "month": "=month(job.due)" }, "missed": "each" },
"closing": { "at": "23:30", "days": "last", "run": "close_month" }
```

- `every`（`15m` `1h` `1d`。1 分以上）か、`at`（時刻を 1 つ、またはいくつか並べる。ワークスペースの時間帯）の、どちらか。
- `days` は `at` と一緒に使う。`mon-fri`、`sat`、`25`（毎月 25 日。`31` は、短い月ではその末日）、`last`（月末）、`last weekday`（月末の平日）、`2nd tue`（第 2 火曜）、`last fri`（最後の金曜）、`04-01`（年に 1 度）。並べてもよい。書かなければ毎日。
- `where` があると、合う記録のすべてに、1 件ずつ別々に操作を行う。1 件が断られても、残りは進む。`on` のない操作は 1 回だけ動き、`where` は書かない。
- `job.due` は、動くはずだった時刻。遅れて動いたときも変わらない。月会費のように期間に属するものには、`today()` ではなくこれを使う。
- `missed` は、パソコンが切れていたなどで Banto が動いていなかった間の分をどうするか。`"once"`（書かないときもこれ）は、まとめて 1 回だけ動き（`job.due` はいちばん新しい時刻）、1 日に 1 回以下の仕事なら、何回分だったかを伝言に残す。`"each"` は、古い順に 1 回分ずつすべて動き、遅れて動いたことを伝言に残す。月会費のように 1 回ずつに意味があるものに使う。`"2h"` のような長さは、それより遅れた分は動かず、何を飛ばしたかを伝言に残す。お知らせなどに使う。
- 1 日に 1 回以下の仕事は、うまくいかなくても、その回をすぐにはあきらめない。1 件も通らなかったときや、決まり以外の理由で止まったときは、1 分後、10 分後、1 時間後、6 時間後にやり直す。`"missed": "each"` なら、原因がなくなるまで 6 時間ごとに続ける。すでに通った分を 2 度行うことはない。伝言に残り、仕事の名前で `retry` を呼べば、すぐに動く。
- 毎分時計を見に行くことはない。次の時刻を知っていて、それまで眠っている。手元のパソコンでは、AI が `banto mcp` でつながっているか、`banto serve` が動いている間だけ動く。

### when: 記録が変わったとき

```json
"reorder": { "on": "products.update", "if": "before.stock >= 5 and stock < 5", "run": "order_more", "input": { "qty": "=20 - stock" } },
"welcome": { "on": "bookings.create", "run": "count_visit", "id": "=customer" }
```

- `on` は、1 つのコレクションの `create` `update` `delete`。並べてもよい。`before` に変わる前の値が入っているので、`before.stock >= 5 and stock < 5` は、下回った瞬間だけ成り立ち、その後の変更では成り立たない。
- 元の変更と一体になっている。両方とも保存されるか、どちらも保存されないか。`undo` は両方を戻し、`preview` は両方を見せる。操作が断られたり人を待ったりすれば、元の変更もそうなる。
- 操作は、変わった記録に対して動く。別の記録なら `id` で指す。`delete` の後は、`id` か、`on` のない操作が要る。
- 誰が変えたか、その人に何ができるかに関係なく動く。手で書いても、操作でも、定期の仕事でも同じ。動かないのは、取り消しと取り込みだけ（取り込みは `hooks: true` なら動く）。
- 動くのは、レコードに書き込まれたとき。`rollup` や `formula` の値が動いても、そのレコードには書き込まれないので、計算の元になるコレクションを見る。
- 1 つの記録には、1 回の変更で 1 度だけ動く。途中で何度書かれても 1 つの変更として扱い、`before` はそのすべてより前の値になる。同じ変更の中で作られた記録に、動き出した操作が書き込んだときは、作られた時点からの `update` として扱う。互いに動かし合う 2 つも、そこで終わる。新しい記録が次の記録を作るつながりは、続けて 10 回まで。それより長いと断り、何も保存しない。

### inbox: ほかのサービスから知らせが来たとき

```json
"stripe": {
  "verify": "stripe", "secret": "$STRIPE_SECRET",
  "if": "type == 'checkout.session.completed'",
  "run": "mark_paid", "id": "=data.object.metadata.booking", "input": { "amount": "=data.object.amount_total" }
},
"line": { "verify": "line", "secret": "$LINE_SECRET", "if": "type == 'message'", "run": "receive_message", "input": { "from": "=source.userId", "text": "=message.text" } }
```

相手のサービスは `https://<ワークスペース>/inbox/<名前>` へ送る。相手の署名があるものだけを受け入れ、ほかは 401 を返して何も残さない。

- `verify` は `stripe` `line` `github` `slack` `standard`（多くのサービスが従う [standardwebhooks.com](https://www.standardwebhooks.com)）`svix` `banto`（ほかの Banto の hooks）。それ以外は形を書く: `{ "header": "X-Signature", "algorithm": "sha256", "encoding": "hex", "prefix": "sha256=", "timestamp": "X-Time", "signed": "{timestamp}.{body}", "id": "X-Id" }`。`header` のほかは省ける。署名できない相手なら、`{ "header": "Authorization", "token": true }` で、ヘッダーと秘密の値を比べる。
- `secret` は環境変数の名前で、値そのものは書かない。Cloudflare では `npx wrangler secret put STRIPE_SECRET`、手元では `banto serve` の環境に設定する。会話に秘密を残さないため、本人が行う。
- 式では、届いた中身の名前を使う。`data.object.id`、並びの最初なら `items.0.price`。この名前は前もって確かめられず、無いものは空になる。先に、相手のサービスの説明書で実際の知らせの形を見る。
- `each` は、並びの 1 つずつに操作を動かす。その中の名前は前置きなしで使え、全体は `sent.` で見える。LINE の `events` は決まっているので、書かなくてよい。
- 同じ知らせが 2 度来ても、動くのは 1 度。相手が付けた番号、`once`（`"once": "order.id"` など）、どちらもなければ中身で見分ける。GitHub のように番号に署名を付けない相手では、同じ中身が別の番号で来ると 409 で断る。
- 知らせは、操作を動かす前に保存する。操作が断られたら、1 分後、10 分後、1 時間後、6 時間後にやり直す。それでもだめなら伝言に残るので、原因を直してから `retry` で動かす。中身は、片付いたらすぐに消す。
- 長く止まっていた後は、相手が知らせを送り直すより先に、定期の仕事が動く。未入金を取り消すような仕事は、`createdAt < now('-2d')` のように余裕を持たせるか、`"missed": "1h"` で眠っていた間の分を飛ばす。
- 足すときと変えるときは、人に確かめる。

`messages` で、それぞれの仕事が次に動く時刻、うまくいかなかったこと、外への知らせがどの記録のものか、届いた知らせが見える。受け口の `lastRefused` は、Banto が動き始めてから最後に断った知らせ。鍵の間違いなどに気づける。

**公開中のものの下書き**に、別のコレクションや状態は要らない。`prepare` は、いまのものを使ったまま、どの記録の次の版も預かる。`preview_link` で見せ、`release` で切り替える（日時も決められる）。`draft` のような状態は、まだ誰にも見せていない記録のために使う。

**ファイル** は、最後に使われてから 90 日残り（取り消しのため）、その後は自動で消える。いちばん上かコレクションに `"keepFiles": "30d"` や `"forever"` と書いて変えられる。

## plugins: 部品を足す

ここまでが芯。ほかの使い道は、部品（プラグイン）で足す。名前と設定を書くと働き、消すと止まる。

```json
"plugins": { "site": { "pages": { "/": { "title": "はじめに", "html": "<h1>ようこそ</h1>" } } } }
```

足すのも変えるのも、ほかの変更と同じ `patch` で行い、前の版に戻せる。使える部品は `describe` に出る。

## 変えるとき

1. `plan` に、変える所だけを `patch` で渡す。`null` を書いた場所は消える。
2. `misfits` に、合わない既存のデータの件数が出る。変更は止まらない。種類の違う値や、種類は合っていても形の違う値（日付だった項目を日時にしたときの日付など）は、誰かが書き直すまでそのまま残り、条件にも合計にも入らない。新しい `rules` や `unique` に合わない記録は、合うように直すまで、次に書くときに断られる。新しい `noOverlap` に合わない記録は、時間を変えるときに断られる。5,000 件を超えるコレクションでは、新しいほうから 5,000 件を見る。
3. `apply` する。項目、決まり、操作を足すのも変えるのも、そのまま通る。人に確かめるのは、次のものを含むときだけ。
   - 役割にできることを増やす変更と、`public` を開くこと。`public` 以外の新しい役割を足すだけなら、そのまま通る
   - 計算式、集計、操作の答え、知らせを通して、本来読めない項目が誰かに見えるようになる変更。計算する項目は設計図の権限で計算されるので、読む権限を渡すのと同じことになる。すでにある条件の数字を変えるだけなら、そのまま通る
   - `agentLimit` `session` `sessionMax` を緩める、ファイルを残す期間（`keepFiles`）を短くする、`faceId` を外す
   - `hooks` と `inbox` を足す、変える
   - 部品が「確かめる」としている変更
   - `ask` の付いた操作の変更と、その操作だけが書く `locked` の項目に触れる変更（すり抜けを防ぐため）。`ask` を足すだけ、きつくするだけ（`> 5000` を `> 3000` に、`元の条件 or 新しい条件` に）なら、そのまま通る

- 改名は `rename` を使う: `{ "rename": { "customers.tel": "phone" } }`。値も帳簿もついてくる。式の中の古い名前は、同じ `patch` で直す。
- 項目やコレクションを消しても、値は残る。書き戻せば、また読める。前の版には `{ "revision": 3 }` で戻せる。
