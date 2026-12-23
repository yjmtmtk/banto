# Developing Banto

This is for changing the engine. To set up or use a workspace, follow "For the AI" in README.md instead, and work in the folder of the workspace.

- How to write a blueprint: docs/blueprint.md. Why it is built this way: docs/design.md.
- Add no runtime dependencies. Node runs the TypeScript by stripping types, so no enums and no parameter properties.
- Every write goes through `Workspace.write()`, every read through `Workspace.select()`. Do not check permissions anywhere else.
- Expressions only become SQL. Do not add an evaluator in JavaScript.
- To add an operation, add one entry to the table in src/ops.ts. HTTP, MCP and the CLI pick it up.
- The core (files directly in src/) knows no particular use, such as websites. Uses live in src/plugins/, and only src/plugins.ts imports them.
- src/workspace.ts must not import node: modules that Workers lacks.
- After changing web/, docs/blueprint.md, docs/rest.md, docs/guides/ or docs/plugins/, run `npm run assets`.
- Keep it fast. One operation asks the database few times, never once per row, and reads no growing table from end to end. test/speed.test.ts checks this with query plans; add new operations there. Measure at 100,000 rows. Add an index only when a measurement shows it pays. Background work goes in small batches. Never trade permission checks or the journal for speed.
- Check with `npm run check` and `npm test`.

## Releases

- People upgrade from tag to tag with `banto upgrade`, so main reaches them only when a version is tagged.
- To release: raise the version in src/version.ts, package.json and package-lock.json, add what changed for people to CHANGELOG.md and docs/ja/changelog.md, commit, `git tag v0.0.0`, push both. Never move a tag.
- Raise FORMAT in src/version.ts only when an earlier engine could not work with the data any more. After that nobody can go back, so prefer additions an earlier engine ignores.

## Language

- Code, comments, errors, the CLI, and everything an AI reads are in English.
- Whatever a person reads on a page, in a confirmation or on a form comes from src/messages.ts, in English and Japanese. Labels in a blueprint stay as the workspace wrote them.
- During development every document also exists in Japanese: docs/ja/ and README.ja.md. Change both together. Presets come in both too: blueprints/ and blueprints/ja/.
