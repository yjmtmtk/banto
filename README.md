# Banto（番頭）

**AI に任せ、人が決める。** 設計図 1 つで動く、小さな業務バックエンドです。

予約、在庫、お知らせ、経費の承認。そうした仕事の台帳を AI に任せながら、返金や削除のような大事な判断だけは人のところに届くようにします。昔の商家で、番頭が店を回し、旦那が要所を決めたのと同じ分担です。

<img src="docs/desk.png" width="320" alt="スマホの承認画面。AI からの依頼が、理由と変わる内容つきで並び、断るか認めるかを選べる">

## できること

- **設計図 1 つで全部が決まる。** データの形、業務の決まり、操作、誰に何を任せるかを 1 つの JSON に書きます。書いた操作は、そのまま HTTP、MCP（AI の道具）、CLI、画面に現れます。コードもデプロイも要りません。
- **AI が店の形も変えられる。** 「電話番号の欄を足して」と頼めば、番頭が設計図を直します。項目を足すのは任せ、権限や決まりを緩める変更は人に伺います。
- **伺い。** `"cancel_booking": { "ask": "input.refund > 5000" }` と書けば、5,000 円を超える返金だけが止まり、理由と変わる内容がスマホに届きます。認めた後にデータが動いていて結果が変わるなら、実行しません。AI は、どの役割でも自分では認められません。
- **数を保存しない。** 残席や在庫は、毎回計算します。`left >= 0` と書いておけば、同時に申し込みが来ても定員を超えません。
- **帳簿。** 誰が、いつ、なぜ変えたかが残り、取引ごとに元へ戻せます。
- **置き場所を選ばない。** 手元の Node.js でも、Cloudflare でも、同じエンジンが動きます。実行時の依存パッケージはありません。

## はじめる

Node.js 22.18 以上が必要です。`npm install` は要りません。

```sh
git clone https://github.com/yjmtmtk/banto && cd banto
node src/cli.ts init ../myshop --preset booking
node src/cli.ts serve --dir ../myshop
```

表示された `http://127.0.0.1:8787/desk` を開き、「あなたの鍵」を入れると、画面が開きます。見本は `booking`（予約）、`stock`（在庫と受注）、`news`（お知らせと問い合わせ）、`approval`（経費の承認）の 4 つです。`--preset` を付けなければ、空の店から始まります。

別の端末で、番頭（AI）として触ってみます。

```sh
alias banto="node $PWD/src/cli.ts --dir $PWD/../myshop"
banto create sessions title=藍染め体験 "startsAt=2099-05-01 10:00" capacity=6 price=6000
banto find sessions --where "left > 0"
banto delete sessions <id> -m "日程を間違えた"     # 伺いになる。画面で認めると消える
```

## AI をつなぐ

**手元の AI**（Claude Code など、stdio で MCP につなぐもの）

```sh
claude mcp add banto -- node /絶対パス/banto/src/cli.ts mcp --dir /絶対パス/myshop
```

**離れた AI**（インターネットに置いた店につなぐもの）

コネクタの URL に `https://あなたの店/mcp` を入れます。ログインの画面が開くので、自分の鍵を入れて許可してください。AI に渡るのは、90 日で切れる MCP 専用の鍵です。持ち主の鍵で許可しても、AI は番頭としてしか動けません。

つないだら、「うちの店の台帳を作りたい」と話しかけるだけです。設計図の書き方は、AI が自分で読めます。

## サイトに載せる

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

ファイルの置き場所（R2）を使うには、Cloudflare の管理画面で支払い方法の登録が必要です。最後の行で、持ち主の鍵と番頭の鍵が 1 度だけ表示されます。終わったら `npx wrangler secret delete BANTO_SETUP` で合言葉を消せます。手元の店は `banto export 店.json --owner` で書き出し、置いた先に `import` できます。

## 読みもの

- [設計図の書き方](docs/blueprint.md)
- [設計の考え方](docs/design.md): なぜこの形か、何を守り、何を守らないか

## いまの状態

0.1、作りはじめです。分かっている限界を書いておきます。

- 本番の Cloudflare に置いて、予約の競合、伺い、取り消し、ファイル、定期実行、MCP、ログインが動くことを確かめました（2026-12-23）。長く運用した実績は、まだありません。
- 書き出し（export）に、画像などファイルの中身は入りません。
- どのレコードにも載せなかったアップロードは、自動では消えません。
- 手元で使うときの鍵は `.banto/keys.json` に入ります。そのフォルダを自由に読める AI は、持ち主の鍵も読めます。承認を確かな歯止めにしたいなら、店は AI の手が届かない場所に置いてください。
- 検索エンジン向けの、サーバー側での HTML の書き出しと RSS は、まだありません。

## 開発

```sh
npm install
npm test          # Node、HTTP、MCP、OAuth、CLI、workerd
npm run check     # 型
npm run assets    # web/ と docs/blueprint.md を直したら
```
