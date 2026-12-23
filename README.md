# Banto（番頭）

**AI に任せ、人が決める。** 設計図 1 つで動く、小さな業務バックエンドです。

予約、在庫、お知らせ、経費の承認。そうした仕事の台帳を、AI との会話だけで動かします。**管理画面はありません。** 「明日の空きは？」「山田さんの予約を取り消して」「電話番号の欄を足して」と頼めば済みます。

確認は、必要なときだけ求めます。ふだんの操作は、尋ねずに済ませます。間違えても、取引ごとに元へ戻せるからです。人に確かめるのは、あなたが「5,000 円を超える返金は聞いて」のように決めたときと、戻せないことや、AI が自分の権限を広げることだけです。

<img src="docs/ask.png" width="320" alt="確認のページ。AI の理由と、変わる内容が 1 件だけ表示され、断るか認めるかを選べる">

確認が要るとき、AI は会話の中にリンクを 1 つ出します。開くとその 1 件だけが見え、Face ID や指紋で認めるか断ります。

## できること

- **設計図 1 つで全部が決まる。** データの形、業務の決まり、操作、誰に何を任せるかを 1 つの JSON に書きます。書いた操作は、そのまま HTTP、MCP（AI の道具）、CLI に現れます。コードもデプロイも要りません。
- **AI が店の形も変えられる。** 「電話番号の欄を足して」と頼めば、番頭が設計図を直します。前の版に戻せるので、ふつうの変更は尋ねません。役割の権限や、あなたが決めた確認を変えるときだけ、人に確かめます。
- **確認の条件は、会話で決める。** 「5,000 円を超える返金は聞いて」と言えば、AI が操作に `"ask": "input.refund > 5000"` と書きます。それ以下の返金は止まりません。やめるのも、言うだけです（緩めるときは、1 度だけ確かめます）。認めた後にデータが動いていて結果が変わるなら、実行しません。AI は、どの役割でも自分では認められません。
- **数を保存しない。** 残席や在庫は、毎回計算します。`left >= 0` と書いておけば、同時に申し込みが来ても定員を超えません。
- **サイトも、会話で作る。** 「お知らせのページを作って」と頼むと、AI がページを設計図に書き、店の URL でそのまま公開されます。検索エンジンに載る HTML、共有用の情報、サイトマップ、RSS が付きます。訪問者に見せると決めたデータしか、ページには出ません。
- **帳簿。** 誰が、いつ、なぜ変えたかが残り、取引ごとに元へ戻せます。
- **置き場所を選ばない。** 手元の Node.js でも、Cloudflare でも、同じエンジンが動きます。実行時の依存パッケージはありません。
- **増えても速い。** 権限も計算も、SQLite への 1 回の問い合わせにまとめ、集計には専用の索引を自動で作ります（下の「速さ」）。

## はじめる

Node.js 22.18 以上が必要です。`npm install` は要りません。

```sh
git clone https://github.com/yjmtmtk/banto && cd banto
node src/cli.ts init ../myshop --preset booking
claude mcp add banto -- node $PWD/src/cli.ts mcp --dir $PWD/../myshop
```

最後の行は Claude Code の例です。stdio で MCP につなぐ AI なら、同じ命令で動きます。あとは「藍染め体験を 5 月 1 日の 10 時に、定員 6 人で」と話しかけてください。

`init` が表示する `http://localhost:8787/join#…` を、AI をつないだ状態で開くと、その端末の指紋や顔で確認に答えられるようになります。見本は `booking`（予約）、`stock`（在庫と受注）、`news`（お知らせと問い合わせ）、`approval`（経費の承認）の 4 つです。`--preset` を付けなければ、空の店から始まります。

AI を通さず、番頭として命令で触ることもできます。

```sh
alias banto="node $PWD/src/cli.ts --dir $PWD/../myshop"
banto create sessions title=藍染め体験 "startsAt=2099-05-01 10:00" capacity=6 price=6000
banto find sessions --where "left > 0"
banto delete sessions <id> -m "日程を間違えた"     # 尋ねずに消える
banto undo <tx>                                    # 元に戻る
```

## 離れた AI をつなぐ

インターネットに置いた店には、claude.ai や ChatGPT のように、離れた AI もつなげます。コネクタの URL に `https://あなたの店/mcp` を入れると、許可のページが開きます。登録した端末なら、Face ID や指紋で済みます。AI に渡るのは、90 日で切れる MCP 専用の鍵です。持ち主が許可しても、AI は番頭としてしか動けません。

つないだら、「うちの店の台帳を作りたい」と話しかけるだけです。設計図の書き方は、AI が自分で読めます。

## いまあるサイトに載せる

新しく作るなら、AI に頼むだけで店の URL にサイトができます（`booking` と `news` の見本には、はじめから入っています）。すでにあるサイトには、次の部品を貼ります。

設計図に `public` の役割を書くと、その範囲だけが鍵なしで開きます。どこに置いた HTML からでも使えます。

```html
<ul data-banto="news" data-limit="5">
  <template><li><time>{publishAt|date}</time> <a href="news.html?id={id}">{title}</a></li></template>
</ul>

<form data-banto-run="book" data-done="予約を受け付けました。">
  <input type="hidden" name="session" value="…">
  <input name="name" required> <input name="seats" type="number" required>
  <button>予約する</button> <p data-message></p>
</form>

<script src="https://あなたの店/banto.js" defer></script>
```

## Cloudflare に置く

```sh
npx wrangler r2 bucket create banto-files
npx wrangler deploy
npx wrangler secret put BANTO_SETUP        # 16 文字以上の、推測できない合言葉
BANTO_URL=https://あなたの店 BANTO_KEY=合言葉 node src/cli.ts open
```

ファイルの置き場所（R2）を使うには、Cloudflare の管理画面で支払い方法の登録が必要です。最後の行で、鍵と、端末を登録するリンクが 1 度だけ表示されます。スマホでリンクを開いて登録すれば、以後、鍵は要りません。終わったら `npx wrangler secret delete BANTO_SETUP` で合言葉を消せます。手元の店は `banto export 店.json --owner` で書き出し、置いた先に `import` できます。写真などのファイルも一緒に移ります。

エンジンを新しくするときは、Cloudflare の Worker の設定（Settings → Build）で、このリポジトリか、自分の複製をつなぎます。入力は初期値のままで動き、以後は `main` に入るたびに自動で入れ替わります。店のデータと鍵は変わりません。

## 速さ

書いた決まりは、毎回 SQL に直して SQLite が実行します。手元（Node.js 22、普通のクラウドの 1 台）での中央値です。通信の時間は含みません。

| 操作 | 予約 1 万件 | 予約 10 万件 |
|---|---|---|
| 開催回を 1 件読む（残席の計算つき） | 0.3 ms | 0.3 ms |
| 開催回の一覧 20 件（残席の計算つき） | 1.1 ms | 8 ms |
| `left > 0` で、200 回から空きを探す | 2.1 ms | 17 ms |
| 新しい順の予約 50 件 | 0.5 ms | 0.6 ms |
| 予約する（定員の検査と帳簿つき） | 0.4 ms | 0.4 ms |
| 全件を月ごとに集計する | 9 ms | 102 ms |

索引のない項目での並べ替えと、全件の集計は、件数に比例して遅くなります。インターネット越しでは、ふつう通信のほうがずっと長くかかります。

## 読みもの

- [設計図の書き方](docs/blueprint.md)
- [設計の考え方](docs/design.md): なぜこの形か、何を守り、何を守らないか

## いまの状態

0.1、作りはじめです。分かっている限界を書いておきます。

- 本番の Cloudflare に置いて、予約の競合、確認、取り消し、ファイル、定期実行、MCP、ログインが動くことを確かめました（2026-12-23）。長く運用した実績は、まだありません。
- 手元で使うときの鍵は `.banto/keys.json` に入ります。そのフォルダを自由に読める AI は、持ち主の鍵も読めます。確認を確かな歯止めにしたいなら、店は AI の手が届かない場所に置いてください。
- 端末の登録は、店のドメインごとです。ドメインを変えたら、登録し直します。
- 会話に貼った写真を、そのまま店に渡せるかは AI のアプリ次第です。渡せないときは、CLI か API で送ります。
- 画像の縮小や、形式の変換はしません。大きな写真は、送る前に小さくしてください。

## 開発

```sh
npm install
npm test          # Node、HTTP、MCP、OAuth、CLI、workerd
npm run check     # 型
npm run assets    # web/ と docs/blueprint.md を直したら
```
