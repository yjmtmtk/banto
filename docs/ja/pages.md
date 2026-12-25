# 人が見るページ

[English](../pages.md)

Banto がページを開くのは、1 件の確認（`/ask/<id>`）、端末の登録（`/join`）、携帯で知らせを受け取る設定と閲覧（`/notify`）、AI の接続（`/oauth/authorize`、命令からは `/oauth/device`）、そして、それぞれが作った[ショートカット](people.md#ai-を使わない人)を並べる枠のダッシュボード（`/dashboard`）の 5 つだけです。導入する人は、これを **コードで** 変えられます。設計図からは変えられません。人が信じて見るページを、AI が会話で作り変えられないようにするためです。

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
| `--alert` `--good` | 問題の知らせと、うまくいった印 |
| `--radius` `--font` | 角の丸み、書体 |
| `--scale` | 全体の大きさの倍率。`1.1` なら 1 割大きくなる |

文字の大きさは、読む人の設定に合わせます。iPhone の文字サイズか、ブラウザの文字サイズです。`--scale` は、それに掛けます。自分で大きさを書くときは、`px` ではなく `calc(var(--t) * 1.2)` のように書いてください（`--t` は本文の大きさ）。`px` で書いた所は、読む人の設定に合わなくなります。ダッシュボードのショートカットにも、色と `--scale` は届きます。書体は届きません。

暗い画面の色は `prefers-color-scheme: dark` で変わります。色を変えるなら、両方を書いてください。どの端末でも明るいままにするなら、すべての色を 1 組だけ書き、`color-scheme: light` を添えます。`logo` か `css` を書くと、画像、書体、CSS を `https:` の場所から読めるようになります。スクリプトは読めません。

## 言語を足す

ページは、見る人の端末の言語に合わせます。会話の中の確認は、その人がページで最後に使った言語です。訳のない言葉は英語で出ます。

```ts
export const PAGES: Pages = {
  languages: { fr: { approve: "Approuver", decline: "Refuser" } },
};
```

言葉の一覧は [`src/messages.ts`](../../src/messages.ts) にあります。日付と数の書き方も、言語に合わせて変わります。設計図の表示名は、ワークスペースが書いたまま出ます。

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
    await request.approve();           // 端末が本人を確かめてから、答えを送る
    location.reload();
  };
</script>
```

見せるものは `request.view` に入っています。値はすべて文字です。`textContent` で入れ、HTML としては入れないでください。

| 名前 | 中身 |
|---|---|
| `state` | `waiting`。答えた後は `done` `running`（長い取り込み） `planned`（決めた日時に行う） `declined`。`withdrawn` は頼んだ側が取り下げたもの、`failed` は認めたのに実行できなかったもの、`prepared` は後から内容が変わり、今は誰にも尋ねていないもの |
| `round` | 同じ変更を、内容を変えて尋ね直したときの、何度目の伺いか。前の伺いへの答えは断られ、最新の内容を読み直す |
| `title` `from` `reason` `workspace` | 題名、誰がいつ頼んだか、AI の書いた理由、ワークスペースの名前 |
| `key` | 金額など、確認の決め手になる値。大きく見せる |
| `sections` | `{ title, rows, note }`。行は `{ label, before, after }` で、`null` は「ない」。`code` のある行は、条件を言葉に直したもので、`code` が設計図での書き方。両方を見せる |
| `stamps` | いまの時刻を記録するだけの行 |
| `changes` | 同じ変化を、元のデータのまま |
| `hidden` | 頼んだ側に見せていない部分があれば `true`。先に `request.reveal()` を呼ぶ |
| `session` | 認めた後、会話の中で答えられる時間。なければ `null` |
| `open` | その人が、このブラウザで、端末を使ってダッシュボードを開いたばかりなら `true`。`approve()` と `decline()` にパスキーは要らない。ほかのサイトでは、いつもない |
| `registered` | 登録した端末が 1 つでもあるか。なければ `/join?next=/ask/<id>` に案内する |
| `result` | 認めた後の結果。新しい鍵や招待は、ここに 1 度だけ入る |

`approve({ note })` `decline({ note })` `reveal()` は、断られると例外になります。`error.message` を見せてください。`NotAllowedError`（人がやめたか、端末が未登録）なら、`/join` に案内します。ページの安全のためのヘッダーは自分で付け、よそのサイトの枠の中に表示させないでください。

変えられないこと: パスキーも、このブラウザで本人を確かめたばかりかどうかも、ワークスペースが自分で確かめ、答えをこの 1 件に結び付けます。データが動いて結果が変わるなら、実行しません。自作のページは、見せ方を誤ることはあっても、勝手に認めることはできません。ただし、人は見えたもので決めます。`key` `sections` `hidden` は、すべて見せてください。

## 自分のアプリから答える

使うサイトをコードに書き、そこから `/confirm.js` を読み込みます。

```ts
export const PAGES: Pages = { origins: ["https://app.example.com"] };
```

```js
import { open } from "https://your-workspace.example/confirm.js";
const request = await open("https://your-workspace.example/ask/tx_…");
```

パスキーは、ワークスペースのホスト名に付いています。使えるかどうかは、それで決まります。

| 画面のある場所 | 使えるか |
|---|---|
| ワークスペースと同じホスト（`ask` か、リバースプロキシ） | 使える。パスキーに対応するすべてのブラウザ |
| `origins` に書いた別のサイト（サブドメインも含む） | Related Origin Requests に対応するブラウザで使える。Chrome と Safari。Firefox は 2026 年 1 月の時点で未対応。ワークスペースのリンクも添えておく |
| `origins` に書いていないサイト | 使えない。ワークスペースが署名を断る |
| iframe の中 | 使えない。ボタンの上に別のものを重ねられるため。代わりにリンクを開く |
| スマホアプリ | 端末のブラウザでリンクを開く。アプリのパスキー機能では試していない |

別のサイトで使うには、ワークスペースが `https` の標準のポートで動いている必要があります。ブラウザが `https://<ワークスペース>/.well-known/webauthn` を読むためです（Banto が返します）。Chrome は、この一覧のうち異なるサイト名を 5 つまでしか使いません。端末の登録は、いつもワークスペースのページで行います。

## 使える端末

画面ロックと、新しめのブラウザがあれば使えます。Face ID、指紋、Windows Hello、暗証番号やパターンのどれでもかまいません。どれもないパソコンでは、ブラウザが出す QR コードを読んで、スマホで答えられます。暗証番号を付けたセキュリティキーも使えます。顔や指紋や暗証番号は、ワークスペースに届きません。届くのは、端末が作った署名だけです。

ほかのアプリの中で開いたページのように、使えない場所では、そのことと、別の場所で開くためのリンクを出します。

## 端末をなくしたとき

いちばん楽なのは、もう 1 台登録してあることです。1 台目を登録した直後のページで「もう 1 台、登録しておく」を開くと、リンクを作れます。後からなら、AI に「別の端末も登録したい」と頼み、認めて、出たリンクをその端末で開きます。

1. **登録した端末が、もう 1 台ある。** なくした端末を止めるよう AI に頼み、認めます。端末は、`members` に名前と日付で並びます。その端末を登録した後にできた AI の接続も、答えに並びます。接続はそのまま使えるので、なくした端末にあったものは、あわせて止めてください。
2. **1 台しかなかった。** 新しい端末で `/join` を開き、持ち主の鍵を入れます。鍵は、ワークスペースを作ったパソコンの `.banto/keys.json` にあります。`banto deploy` を使ったなら `.banto/cloudflare/place.json` です。その後、なくした端末を止めます。
3. **鍵もない。** サーバーを管理している人が、持ち主を入れ直せます。16 文字以上の秘密 `BANTO_RECOVER` を設定し（Cloudflare なら、Worker の Settings、Variables and Secrets）、`/join` を開いて、鍵の代わりに入れます。端末を 1 台だけ登録でき、2 度は使えません。済んだら消してください。

Apple や Google、パスワード管理アプリに保存されたパスキーは、同じアカウントの新しい端末に、自動で戻ります。
