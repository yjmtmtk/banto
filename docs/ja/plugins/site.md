# 部品: site（サイトを出す）

[English](../../plugins/site.md)（AI が読むのは英語版です）

設計図の `plugins.site.pages` に書いたページが、ワークスペースの URL で、そのまま出る。HTML はサーバーで描くので、検索エンジンや共有の画面にも載る。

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
- 枠に `<html lang="…">` を書くと、日付とお知らせの言語が決まる。書かなければ、かなのあるページは日本語、ほかは英語とみなす。
- `of` を付けた `/news/{id}` は、1 件のページ。`{slug}` のように、ほかの項目でも選べる（`unique` を付けておく）。
- 一覧は `data-banto="コレクション"` と、その直下の `<template>`。`data-where` `data-sort` `data-limit` で絞る。1 件のページの中では、`data-where="session == {id}"` のように、その 1 件の値を条件に使える。`data-id="?id"` は、URL の `?id=` の 1 件。
- `{項目}` は文字として入る。`|date` `|datetime` `|time` `|number` `|file`（ファイルの URL） `|excerpt`（はじめの 120 文字）で形を変える。参照は `{session.title}` のように 1 つたどれる。Markdown は `data-html="項目"` で入れる。`data-if="項目"` は、空なら要素ごと消える。
- フォームは `data-banto-run="操作"` か `data-banto-create="コレクション"`。結果は `data-message` の要素に出る。うまくいけば `data-done` の言葉、断られたらその理由。操作が人の確認（`ask`）を待つときは、まだ何も保存していないので、`data-asked` の言葉を代わりに出す（「確認してメールでお知らせします」など）。
- 共有用の情報（OGP）、canonical、`/sitemap.xml`、`/robots.txt` は自動で付く。載せたくないページは `"noindex": true`。見つからないときのページは `/404`。
- 写真は `upload` で送り（`public` に `upload` があれば、フォームの `<input type="file" name="photo">` でも受け取れる）、`/files/<id>` で使う。ページや公開中の本文に書いたものだけが、訪問者に見える。
- ページのスクリプトは、ワークスペースの本体から切り離した場所で動く。`localStorage` と Cookie は使えない。
- 直すときは、`blueprint` に `path: "plugins.site.pages./news"` を渡して、その 1 ページだけを読む。`"ask": true` を付けたページは、次に変えるとき、人に確かめる。

## すでにあるサイトに載せる

どこに置いた HTML でも、`banto.js` を読み込めば、同じ書き方の一覧とフォームが動く。`"plugins": { "site": {} }` だけで使える。こちらはブラウザで描く。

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

公開する前に、HTML を `check` に渡します（命令なら `banto check @page.html`）。ないコレクションや項目、間違った条件、訪問者に見えないもの、断られるフォームを教えます。 `check` は、ほかのサイトのページだけのもの。ワークスペースとそのページは、`plan` と `apply` が確かめる。
