# Developing Banto

This is for changing the engine. To set up or use a shop, follow "For the AI" in README.md instead, and work in the folder of the shop.

- How to write a blueprint: docs/blueprint.md. Why it is built this way: docs/design.md.
- Add no runtime dependencies. Node runs the TypeScript by stripping types, so no enums and no parameter properties.
- Every write goes through `Shop.write()`, every read through `Shop.select()`. Do not check permissions anywhere else.
- Expressions only become SQL. Do not add an evaluator in JavaScript.
- To add an operation, add one entry to the table in src/ops.ts. HTTP, MCP and the CLI pick it up.
- The core (files directly in src/) knows no particular use, such as websites. Uses live in src/plugins/, and only src/plugins.ts imports them.
- src/shop.ts must not import node: modules that Workers lacks.
- After changing web/, docs/blueprint.md, docs/rest.md, docs/guides/ or docs/plugins/, run `npm run assets`.
- Keep it fast. One operation asks the database few times, never once per row, and reads no growing table from end to end. test/speed.test.ts checks this with query plans; add new operations there. Measure at 100,000 rows. Add an index only when a measurement shows it pays. Background work goes in small batches. Never trade permission checks or the journal for speed.
- Check with `npm run check` and `npm test`.

## Language

- Code, comments, errors, the CLI, and everything an AI reads are in English.
- Whatever a person reads on a page, in a confirmation or on a form comes from src/messages.ts, in English and Japanese. Labels in a blueprint stay as the shop wrote them.
- During development every document also exists in Japanese: docs/ja/ and README.ja.md. Change both together. Presets come in both too: blueprints/ and blueprints/ja/.
