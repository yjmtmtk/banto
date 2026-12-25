# プラグイン

[English](../plugins.md)

Banto の芯は、台帳、決まり、操作、確認、帳簿です。それ以外の使い道は、プラグインで足します。

- **入れる** のは、ワークスペースを動かす側です。コードを `src/plugins.ts` に並べます。
- **使う** のは、ワークスペースです。設計図の `plugins` に名前と設定を書くと働き、消すと止まります。会話で足せて、前の版にも戻せます。

## 入っているもの

| 名前 | できること |
|---|---|
| [`site`](plugins/site.md) | ワークスペースの URL で Web サイトを出す。すでにあるサイトにも、ブラウザか、そのサイトのサーバーを通して、一覧やフォームを載せる |
| [`view`](plugins/view.md) | レコードを、用意された表示で画面に出す。数字、表、グラフ、ボード、カレンダー、ガントチャート、地図、座席図、組織図、請求書、QR コードの付いたラベルなど、86 種類。「見せて」と言えば、AI がリンクを渡す |

芯に `site` を足したものを **Banto CMS** と呼びます。別の製品ではなく、`banto init --preset news` で始まる組み合わせの名前です。

## 作る

```ts
import type { Plugin } from "../plugin.ts";

interface Config { collection: string }

/** /status に、公開中の件数だけを出す。 */
export const status: Plugin<Config> = {
  name: "status",
  summary: "公開中の件数を /status に出す",
  guide: "`{ \"collection\": \"news\" }` と書く。",
  check(config, bp, bad) {
    if (!bp.collections[config.collection]) bad("collection", "このコレクションはありません");
  },
  changes: (before, after) => [{ path: "", kind: !before ? "add" : !after ? "remove" : "change", careful: false }],
  fetch(host, request, url) {
    if (url.pathname !== "/status") return null;
    return Response.json(host.visit("summarize", { collection: host.config.collection }));
  },
};
```

これを `src/plugins.ts` の配列に足します。型と、それぞれの役目は [`src/plugin.ts`](../../src/plugin.ts) にあります。

| 書くもの | 役目 |
|---|---|
| `summary` `guide` | AI が、使いどきと書き方を知る |
| `check` | 設定の間違いを、`apply` の前に場所つきで返す |
| `inspect` | ワークスペースの外で作ったもの（別のサイトのページなど）を調べる。操作 `check` から呼ばれる |
| `notes` | 間違いではないが、思いどおりにならないことを知らせる |
| `changes` | 何が変わり、人に確かめるべきかを決める。書かなければ、いつも確かめる |
| `describe` | AI に見せる、いまの設定のあらまし |
| `page` | 訪問者が 1 件の記録を見るページのパス。確認用リンクが開く |
| `shows` | 誰にでも見せているファイル。種類も伝わるので、ほかのものを開かずに済む |
| `names` | URL に使う文字の項目。`host.former()` で、前の値からその記録を探せる |
| `cards` | AI が `view` に書いた数行から、ダッシュボードのカードを作る。AI は HTML を書かずに済む。使っているプラグインにこれがあると、`show_view` が現れる |
| `commands` | ワークスペースを動かす人のコマンド。`banto map` など、AI を通すには大きすぎるもののため |
| `fetch` | HTTP の受け持ち。`Cache-Control` に `public` と書いた答えは、その時間、全員に使い回される。URL だけで決まる答えにしか付けない |

## 越えられない線

プラグインが守ることを期待するのではなく、芯が守らせます。

- データは、鍵のない訪問者として呼ぶ `host.visit()` でだけ読み書きできます。`public` の役割に許していないことは、できません。カードは何を読むかを言うだけで、読むのは芯です。開いた人の権限で読みます。プラグインのカードからは、何も書けません。
- `/api` `/mcp` `/ask` `/join` `/oauth` `/files` などの芯の場所は、受け持てません。
- 返した応答には、芯が必ず `sandbox` を付けます。プラグインのページから、承認のパスキーには手が届きません。

これは設定や、AI の書いた HTML からワークスペースを守るための線です。コードそのものはワークスペースと同じ場所で動くので、信用できるものだけを入れてください。

いまのプラグインが受け持てるのは、設定、HTTP、カード、コマンドです。AI の道具を増やす口は、必要になったときに足します。外への通知は芯の `hooks` で、外からの知らせは `inbox` でできます。
