# 部品: site（サイトを出す）

[English](../../plugins/site.md)（AI が読むのは英語版です）

記録をウェブサイトに出す。使い方は 3 つあり、HTML に書く印（`data-banto` や `{項目}` など。下で説明する）は、どれも同じ。

| | ページの置き場所 | データを入れるのは | 向いているもの |
|---|---|---|---|
| 1. [ワークスペースのページ](#ワークスペースのページ) | 設計図の中。ワークスペースの URL で出る | ワークスペース。返す前に入れる | ほかに何も動かさずに作るサイト |
| 2. [banto.js](#すでにあるサイトに載せる) | どこのサイトでもよい。ただのファイルでもよい | 見る人のブラウザ。ページが開いたあとに入れる | すでにあるサイトに、一覧やフォームを足す |
| 3. [`/draw`](#自分のサーバーがあるサイト) | 自分のサーバーがあるサイト。Astro で作って Worker で出すものなど | ワークスペース。そのサーバーが、返す前に頼む | ほかの道具で作り、検索エンジンに全部読ませたいサイト |

1 と 3 では、検索エンジンや共有の画面にもデータが載る。2 では、少し遅れて出る。2 と 3 は、1 つのページで一緒に使える。一覧は `/draw`、フォームは `banto.js` にする。

## ワークスペースのページ

設計図の `plugins.site.pages` に書く。

```json
"plugins": { "site": { "pages": {
"*": { "html": "<style>…</style><header>サイト名</header><main>{content}</main>" },
"/": { "title": "お知らせ", "html": "<h1>お知らせ</h1><ul data-banto='news' data-limit='20'><template><li><time>{publishAt|date}</time> <a href='/news/{id}'>{title}</a></li></template><li data-empty>まだありません</li></ul>" },
"/news/{id}": { "of": "news", "title": "{title}", "description": "{body|excerpt}", "image": "{image|file}",
  "html": "<h1>{title}</h1><img data-if='image' src='{image|file}' alt=''><div data-html='body'></div>" },
"/contact": { "title": "お問い合わせ", "html": "<form data-banto-create='inquiries' data-done='送りました'><input name='name' required><button>送る</button><p data-message></p></form>" },
"/feed.xml": { "feed": "news", "title": "お知らせ", "item": "title", "body": "body", "date": "publishAt", "link": "/news/{id}" }
} } }
```

- **見えるのは、`public` の役割に読ませたものだけ。** 見えないデータを使うと、`plan` と `apply` の `notes` で知らせる。
- `*` は全体の枠。`{content}` に各ページが入る。`<style>` はここに書く。枠もスタイルも書かなければ、標準の見た目になる。
- 枠に `<html lang="…">` を書くと、日付とお知らせの言語が決まる。日付の形は地域による。`en` は Jan 12、`en-GB` は 12 Jan。書かなければ、かなのあるページは日本語、ほかは英語とみなす。
- `of` を付けた `/news/{id}` は、1 件のページ。`{slug}` のように、ほかの項目でも選べる（`unique` を付けておく）。`slug` を変えると、前の URL は自動で新しい URL に転送される（301）。このページを作る前に変えた分も同じ。訪問者に見えなかった間の `slug` からは、転送しない。前の値をいま使っている記録があれば、そちらを出す。`text` の項目で働く。
- 一覧は `data-banto="コレクション"` と、その直下の `<template>`。`data-where` `data-sort` `data-limit` で絞る。1 件のページの中では、`data-where="session == {id}"` のように、その 1 件の値を条件に使える。`data-id="?id"` は、URL の `?id=` の 1 件。
- **長い一覧の続き**: 一覧の中、`<template>` の隣に `<a data-more>もっと見る</a>` を書く。表や `<ul>` では、専用の `<tr><td>` や `<li>` に入れる。続きがあるときだけ、いつも記録の後ろに出て、押すたびに `data-limit` 件ずつ増える。一覧の中の一覧では使えない。
- `{項目}` は文字として入る。`|date` `|day`（1月12日） `|datetime` `|time` `|number` `|file`（ファイルの URL） `|excerpt`（はじめの 120 文字） `|label`（`select` の `labels` に書いた、選択肢の呼び名）で形を変える。参照は `{session.title}` のように 1 つたどれる。`{makers.name}` のように相手が複数なら、全部をカンマで区切って出す。Markdown は `data-html="項目"` で入れる。`data-if="項目"` は、空なら要素ごと消える。`data-if="!項目"` は、空でなければ消える。
- **1 件の中の、いくつもの値**: `data-each="項目"` を付けた要素が、値の数だけ繰り返される。`{item}` が、その 1 つ。写真なら `<img data-each="photos" src="{item|file}" alt="{name}">`。`list` の価格表なら `<table data-if="sizes"><tr data-each="sizes"><td>{item.size}</td><td>{item.price|number}</td></tr></table>`。タグ（`multiple` の `ref`）なら `<a data-each="tags" href="/tag/{item.id}">{item.name}</a>`。はじめの 1 つだけなら `{photos.0|file}`。ページの `image` にも使える。
- 時刻は、見る人がどこにいても、ワークスペースの時計で出る。
- できあがったページは、最長 1 分、全員に使い回す。大勢が同時に来ても困らない代わりに、直したものや取り下げたものも、その間は前のまま見えることがある。直した直後は `banto draw /news/opening` で確かめる。こちらは、いつも最新のものが出る。
- フォームは `data-banto-run="操作"` か `data-banto-create="コレクション"`。結果は `data-message` の要素に出る。うまくいけば `data-done` の言葉、断られたらその理由。操作が人の確認（`ask`）を待つときは、まだ何も保存していないので、`data-asked` の言葉を代わりに出す（「確認してメールでお知らせします」など）。
- 共有用の情報（OGP）、canonical、`/sitemap.xml`、`/robots.txt` は自動で付く。載せたくないページは `"noindex": true`。見つからないときのページは `/404`。
- 写真は `upload` で送り（`public` に `upload` があれば、フォームの `<input type="file" name="photo">` でも受け取れる）、`/files/<id>` で使う。ページや公開中の本文に書いたものだけが、訪問者に見える。
- ページのスクリプトは、ワークスペースの本体から切り離した場所で動く。`localStorage` と Cookie は使えない。
- 直すときは、`blueprint` に `path: "plugins.site.pages./news"` を渡して、その 1 ページだけを読む。`"ask": true` を付けたページは、次に変えるとき、人に確かめる。

## すでにあるサイトに載せる

どこに置いた HTML でも、`banto.js` を読み込めば、同じ書き方の一覧とフォームが動く。`"plugins": { "site": {} }` だけで使える。こちらはブラウザで描く。`{session.title}` や `{item.name}` のように参照の先を使うときは、`data-expand="session,tags"` と名前を書いておく。一覧の中の一覧は、外側の 1 件ごとにワークスペースへもう 1 度聞くので、外側を短くするか、`/draw` を使う。

```html
<ul data-banto="news" data-limit="5">
  <template><li><time>{publishAt|date}</time> <a href="news.html?id={id}">{title}</a></li></template>
</ul>

<form data-banto-run="book" data-done="予約を受け付けました。">
  <input type="hidden" name="session" value="…">
  <input name="name" required> <input name="seats" type="number" required>
  <button>予約する</button> <p data-message></p>
</form>

<script src="https://あなたのワークスペース/banto.js" defer></script>
```

`answer` のある操作なら、フォームの中の `<output data-answer="state"></output>` に、答えのその部分が出ます。同じ `name` のチェック欄や `<select multiple>` は、値をいくつも持つ 1 つの項目として送られます。

公開する前に、HTML を `check` に渡します（命令なら `banto check @page.html`）。1 件の記録のページなら、`of` でコレクションも伝えます。ないコレクションや項目、間違った条件、訪問者に見えないもの、断られるフォームを教えます。 `check` は、ほかのサイトのページだけのもの。ワークスペースとそのページは、`plan` と `apply` が確かめる。

## 自分のサーバーがあるサイト

サイトのサーバーが、できあがった HTML をワークスペースに送ると、データの入った HTML が返る。ページにいくつ一覧があっても、1 回で済む。どの言語からでも使え、何も入れなくてよい。設計図は `"plugins": { "site": {} }` だけでよい。

- 一覧のあるページは、HTML を本文にして `POST /draw`。`/draw?id=…` とすると、`data-id="?id"` に使われる。
- 1 件の記録のページは `POST /draw/news/slug/opening`。`news` のうち、`slug` が `opening` のもの。項目の代わりに `id` でもよい。`{title}` がページのどこでも使える。`<title>` や `<meta>` の中でもよい。訪問者に見える記録がなければ 404。
- `data-more` も使える。リンクは同じページに `?more=…` を付けたものなので、下の例のように、URL の `?` から後ろを渡す。ページに `banto.js` があれば、その場に続きが足される。なければ、続きが次のページとして開く。
- その値を前に持っていた記録が、いまは別の値になっているときは、404 に `Banto-Moved: 新しい値` が付く。そのまま URL に入れられる形なので、見る人を 301 でそこへ送る。
- 印のないところは、送ったまま返る。出るのは `public` に読ませたものだけなので、鍵は要らない。ファイルへのリンクには、ワークスペースの住所が付く。2 MB まで。
- 作っている間は、`banto draw @page.html` や `banto draw @page.html news/slug/opening` で、返ってくるものを確かめられる。何も動かしておかなくてよい。
- 答えの得られない一覧が 1 つでもあれば、全体を断り、理由を言う。間違って「まだありません」と出さないため。訪問者の頼みが一度に多すぎるときは 429、ページの書き方が間違っているときや、訪問者に見えないものを頼んだときは 422。

Astro などで作ったページを、Worker のファイルとして出すとき:

```js
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const slug = /^\/news\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    const page = await env.ASSETS.fetch(new URL(slug ? "/news/record" : url.pathname, url));
    if (!page.ok || !page.headers.get("Content-Type")?.startsWith("text/html")) return page;
    const html = await page.text();
    const drawn = await env.BANTO.fetch(`https://your-workspace.example/draw${slug ? `/news/slug/${slug}` : ""}${url.search}`, { method: "POST", body: html }).catch(() => null);
    if (slug && drawn?.status === 404) {
      const now = drawn.headers.get("Banto-Moved");
      return now ? Response.redirect(new URL(`/news/${now}`, url), 301) : new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return new Response(drawn?.ok ? await drawn.text() : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" } });
  },
};
```

- この例の `/news/record` は、印を入れて作った 1 枚のページで、`news` のどの記録にも使う。
- ワークスペースが同じ Cloudflare アカウントにあれば、上のように service としてつなぐ（`"services": [{ "binding": "BANTO", "service": "banto" }]`。service はワークスペースの Worker の名前）。同じゾーンの Worker に普通の `fetch` で頼むと、Cloudflare が断る（エラー 1042）。ほかの場所からは `fetch` でよい。
- ファイルを出す Worker では `run_worker_first` を付ける。付けないと、Worker を通らずにファイルが出る。
- ワークスペースが答えないときは、作ったままのページを出す。`banto.js` も入れておけば、ブラウザが一覧を描く。
- `/draw` の答えは、毎回新しく作る。大勢が同時に見るサイトでは、できあがったページを Cloudflare に取っておかせる。その Worker の設定に `"cache": { "enabled": true }` と書く。`Cache-Control` のとおりに使い回されるので、どの答えにも付け、全員に同じでないものは `no-store` にする。
- 直したものがいつ出るかは `Cache-Control` で決まる。ファイルの `ETag` は渡さない。データが変わっても、ファイルは同じだから。

## フォームを守る

`public` に作らせたものは、だれでも、どこからでも送れる。上限は、1 つの送信元につき 1 分 30 回。たいていの問い合わせフォームは、これで足りる。フォームを作ったら、ボット対策を足せることを一言だけ伝える。望まれなければ、それ以上は勧めない。

ボット対策（Cloudflare Turnstile や hCaptcha など）を付けるときや、決まった場所からの送信だけを受けたいときは、サイト側の小さなサーバー（Worker など）を間に挟む。

1. その記録を作ることだけができる役割を用意する。書ける項目も、フォームにあるものだけにする: `"contact_form": { "can": { "inquiries": { "create": { "fields": ["name", "text"] } } }, "limit": "30/minute" }`。訪問者全員が 1 つの鍵で届くので、この上限は全員の合計になる。
2. その役割のメンバーを `"kind": "agent"` で作り、鍵を出す（`issue_key`）。人が認めると、鍵は 1 度だけ見える。それを本人が、サーバーの秘密の値として登録する。ページには書かない。
3. **`public` からは、その記録を作る権限を外す。** 残っていると、サーバーを通らずに送れるので、確認の意味がなくなる。ページに部品を貼っただけで、サーバーが確かめていないときも同じ。
4. フォームの送り先をそのサーバーにする。サーバーは、トークンが本物かをサービスに問い合わせ、本物のときだけ、鍵を付けて `POST /api/create` を呼ぶ。[REST](../rest.md) を見る。

このフォームは、そのサーバーか、ほかのサイトのページに置く。このプラグインのページは切り離した場所で動くので、そうしたサービスの部品は動かないことがある。`data-banto-create` はワークスペースに直接送るので、ここでは使わない。
