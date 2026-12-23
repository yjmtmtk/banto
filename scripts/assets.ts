/** ブラウザで動く部品と手引きを、配布物に埋め込む。Cloudflare にはファイルを読む場所がないため。 */
import { readFileSync, writeFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
writeFileSync(
  new URL("../src/assets.gen.ts", import.meta.url),
  `// scripts/assets.ts が作るファイル。直接は直さない。
export const PERSON = ${JSON.stringify(read("web/person.js"))};
export const EMBED = ${JSON.stringify(read("web/banto.js"))};
export const GUIDE = ${JSON.stringify(read("docs/blueprint.md"))};
`,
);
