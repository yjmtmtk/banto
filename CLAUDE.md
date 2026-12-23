# Banto の開発

- 設計図の書き方は docs/blueprint.md、設計の理由は docs/design.md。
- 実行時の依存パッケージは増やさない。Node の型はがしで直接動くので、enum や parameter properties は使わない。
- 書き込みは必ず `Shop.write()`、読み取りは必ず `Shop.select()` を通す。権限の判定を別の場所に書かない。
- 式を評価する方法は SQL への変換だけ。JavaScript の評価器を足さない。
- 操作を足すときは src/ops.ts の表に 1 つ足す。HTTP、MCP、CLI には自動で現れる。
- 芯（src/ の直下）は、サイトなど特定の使い道を知らない。使い道は src/plugins/ に置き、芯からは src/plugins.ts だけが読み込む。
- src/shop.ts から node: のうち Workers にないものを読み込まない。
- web/、docs/blueprint.md、docs/plugins/ を直したら `npm run assets`。
- 確かめるのは `npm run check` と `npm test`。
