# Banto の開発

[English](../../CLAUDE.md)

これは、本体を直す人と AI のための決まりです。ワークスペースを作ったり使ったりするときは、[README](../../README.ja.md) の「AI へ」に従い、ワークスペースのフォルダで作業してください。

- 設計図の書き方は [blueprint.md](blueprint.md)、設計の理由は [design.md](design.md)。
- 実行時の依存パッケージは増やさない。Node の型はがしで直接動くので、enum や parameter properties は使わない。
- 書き込みは必ず `Workspace.write()`、読み取りは必ず `Workspace.select()` を通す。権限の判定を別の場所に書かない。
- 式を評価する方法は SQL への変換だけ。JavaScript の評価器を足さない。
- 操作を足すときは src/ops.ts の表に 1 つ足す。HTTP、MCP、CLI には自動で現れる。
- 芯（src/ の直下）は、サイトなど特定の使い道を知らない。使い道は src/plugins/ に置き、芯からは src/plugins.ts だけが読み込む。
- src/workspace.ts から node: のうち Workers にないものを読み込まない。
- web/、docs/blueprint.md、docs/rest.md、docs/guides/、docs/plugins/ を直したら `npm run assets`。
- 画面の見本帳（`npm run catalogue` で作り、catalogue/made/ja.html を開く）は、部品 `view` のすべての種類を、架空のワークスペースの答えを使って、本物のコードで描く。種類を足したら、catalogue/kinds.ts に日本語と英語で 1 つ書く。書かないと型の検査が通らない。
- 速さを保つ。1 つの操作がデータベースに尋ねる回数は少なく、1 行ごとに尋ねない。増えていく表を端から端まで読まない。test/speed.test.ts が実行計画で確かめるので、操作を足したらそこにも足す。10 万件で測る。索引は、測って効いたときだけ足す。裏の仕事は小分けにする。速さのために、権限の確認や帳簿を省かない。
- 直すのは、見つかった場所ではなく原因。同じ原因がほかにもないか探し、それを決めている 1 か所で直し、次に同じものを自分で見つけるテストを足す。
- src/workspace.ts には、切り離せないもの（権限、読み取り、取引、伺い）だけを置く。ほかは、部品として別のファイルに分ける（一覧は [design.md](design.md) の「形」）。部品は、ワークスペースの何を使うかをインターフェースに書き、src/workspace.ts の `own` から受け取る。新しく足すものも同じにする。
- CLI の言葉の読み取りは src/args.ts、ワークスペースへの接続は src/connect.ts。コマンドを足すときは、src/cli.ts に関数を 1 つ書き、表に 1 つ足す。
- 次のものは、1 か所だけで決める。ほかで決め直さない（全部の一覧は [CLAUDE.md](../../CLAUDE.md)）。
  - 何が変わったか: `tx.entries`。変化と数えるか: src/change.ts の `isChange()`。
  - 呼び出し 1 回で終わらない変更が、いまどの状態か: src/changes.ts。状態を変えるのは `move()` だけ。
  - 役割が台帳や操作をどこまで使えるか: src/rights.ts の `grantOf()` と `runOf()`。
  - 役割の `true` が何を指すか: src/rights.ts の `writtenOut()`（読むとき）と src/reach.ts の `spelledOut()`（保存するとき）。
  - 読めないはずの項目が、誰に出ていくか: src/reach.ts の `reaches()`。
  - 2 つの値が同じか: src/json.ts の `alike()`。
  - 記録の言葉の写しがどこにあるか: src/schema.ts の `COPIES`。
- 確かめるのは `npm run check` と `npm test`。

## 言語

- コード、コメント、エラー、CLI、AI が読むものは、すべて英語。
- 人がページ、確認、フォームで読むものは、src/messages.ts に英語と日本語で書く。設計図の表示名は、ワークスペースが書いたまま出す。
- 開発中は、すべての文書に日本語版（docs/ja/ と README.ja.md）を置き、両方を一緒に直す。ひな形も blueprints/ と blueprints/ja/ の両方に置く。
