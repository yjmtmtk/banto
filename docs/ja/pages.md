# 人が見るページ

[English](../pages.md)

Banto がページを開くのは、1 件の確認（`/ask/<id>`）、端末の登録（`/join`）、AI の接続（`/oauth/authorize`、命令からは `/oauth/device`）の 3 つだけです。導入する人は、これを **コードで** 変えられます。設計図からは変えられません。人が信じて見るページを、AI が会話で作り変えられないようにするためです。

何も書かなければ、標準のページが出ます。明るい画面と暗い画面、英語と日本語があります。

## 見た目を変える

`src/pages.ts` に書きます。

```ts
export const PAGES: Pages = {
  logo: { src: "https://example.com/logo.svg", alt: "Indigo House" },
  css: ":root { --main: #0b6e4f; --radius: 4px; --font: Georgia, serif }",
};
```

自分のコードから動かすときは、同じものを渡します。Node なら `serve(local, { pages })`、Cloudflare なら `BantoShop` を継いで `pages` を書きます。

| 変数 | 変わる所 |
|---|---|
| `--main` `--on-main` | 主なボタンと、その文字 |
| `--paper` `--back` | 紙の部分と、その後ろ |
| `--ink` `--dim` `--line` | 文字、控えめな文字、線 |
| `--alert` | 問題の知らせ |
| `--radius` `--font` | 角の丸み、書体 |

暗い画面の色は `prefers-color-scheme: dark` で変わります。色を変えるなら、両方を書いてください。`logo` か `css` を書くと、画像、書体、CSS を `https:` の場所から読めるようになります。スクリプトは読めません。

## 言語を足す

ページは、見る人の端末の言語に合わせます。会話の中の確認は、その人がページで最後に使った言語です。訳のない言葉は英語で出ます。

```ts
export const PAGES: Pages = {
  languages: { fr: { approve: "Approuver", decline: "Refuser" } },
};
```

言葉の一覧は [`src/messages.ts`](../../src/messages.ts) にあります。日付と数の書き方も、言語に合わせて変わります。設計図の表示名は、店が書いたまま出ます。

## 確認の画面を差し替える

`ask` に、`/ask/<id>` で返す自分のページを書きます。中で `/confirm.js` を読み込みます。

```ts
export const PAGES: Pages = {
  ask: () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
};
```

```html
<h1></h1><dl></dl><button>OK</button>
<script type="module">
  import { open } from "/confirm.js";
  const request = await open(location.href);
  document.querySelector("h1").textContent = request.view.title;
  document.querySelector("button").onclick = async () => {
    await request.approve();           // Face ID を求めてから、答えを送る
    location.reload();
  };
</script>
```

見せるものは `request.view` に入っています。値はすべて文字です。`textContent` で入れ、HTML としては入れないでください。

| 名前 | 中身 |
|---|---|
| `state` | `waiting` `approved` `declined` `failed` のどれか |
| `title` `from` `reason` `shop` | 題名、誰がいつ頼んだか、AI の書いた理由、店の名前 |
| `key` | 金額など、確認の決め手になる値。大きく見せる |
| `sections` | `{ title, rows, note }`。行は `{ label, before, after }` で、`null` は「ない」。`code` のある行は、条件を言葉に直したもので、`code` が設計図での書き方。両方を見せる |
| `stamps` | いまの時刻を記録するだけの行 |
| `changes` | 同じ変化を、元のデータのまま |
| `hidden` | 頼んだ側に見せていない部分があれば `true`。先に `request.reveal()` を呼ぶ |
| `session` | 認めた後、会話の中で答えられる時間。なければ `null` |
| `registered` | 登録した端末が 1 つでもあるか。なければ `/join?next=/ask/<id>` に案内する |
| `result` | 認めた後の結果。新しい鍵や招待は、ここに 1 度だけ入る |

`approve({ note })` `decline({ note })` `reveal()` は、断られると例外になります。`error.message` を見せてください。`NotAllowedError`（人がやめたか、端末が未登録）なら、`/join` に案内します。ページの安全のためのヘッダーは自分で付け、よそのサイトの枠の中に表示させないでください。

変えられないこと: パスキーは店が自分で確かめ、この 1 件とこの答えに結び付けます。データが動いて結果が変わるなら、実行しません。自作のページは、見せ方を誤ることはあっても、勝手に認めることはできません。ただし、人は見えたもので決めます。`key` `sections` `hidden` は、すべて見せてください。

## 自分のアプリから答える

使うサイトをコードに書き、そこから `/confirm.js` を読み込みます。

```ts
export const PAGES: Pages = { origins: ["https://app.example.com"] };
```

```js
import { open } from "https://your-shop.example/confirm.js";
const request = await open("https://your-shop.example/ask/ask_…");
```

パスキーは、店のホスト名に付いています。使えるかどうかは、それで決まります。

| 画面のある場所 | 使えるか |
|---|---|
| 店と同じホスト（`ask` か、リバースプロキシ） | 使える。パスキーに対応するすべてのブラウザ |
| `origins` に書いた別のサイト（サブドメインも含む） | Related Origin Requests に対応するブラウザで使える。Chrome と Safari。Firefox は 2026 年 1 月の時点で未対応。店のリンクも添えておく |
| `origins` に書いていないサイト | 使えない。店が署名を断る |
| iframe の中 | 使えない。ボタンの上に別のものを重ねられるため。代わりにリンクを開く |
| スマホアプリ | 端末のブラウザでリンクを開く。アプリのパスキー機能では試していない |

別のサイトで使うには、店が `https` の標準のポートで動いている必要があります。ブラウザが `https://<店>/.well-known/webauthn` を読むためです（Banto が返します）。Chrome は、この一覧のうち異なるサイト名を 5 つまでしか使いません。端末の登録は、いつも店のページで行います。
