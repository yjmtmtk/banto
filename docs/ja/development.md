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
- web/、docs/blueprint.md、docs/plugins/ を直したら `npm run assets`。
- 速さを保つ。1 つの操作がデータベースに尋ねる回数は少なく、1 行ごとに尋ねない。増えていく表を端から端まで読まない。test/speed.test.ts が実行計画で確かめるので、操作を足したらそこにも足す。10 万件で測る。索引は、測って効いたときだけ足す。裏の仕事は小分けにする。速さのために、権限の確認や帳簿を省かない。
- 確かめるのは `npm run check` と `npm test`。

## 言語

- コード、コメント、エラー、CLI、AI が読むものは、すべて英語。
- 人がページ、確認、フォームで読むものは、src/messages.ts に英語と日本語で書く。設計図の表示名は、ワークスペースが書いたまま出す。
- 開発中は、すべての文書に日本語版（docs/ja/ と README.ja.md）を置き、両方を一緒に直す。ひな形も blueprints/ と blueprints/ja/ の両方に置く。
