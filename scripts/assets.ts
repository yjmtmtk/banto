/** 画面と手引きを、配布物に埋め込む。Cloudflare にはファイルを読む場所がないため。 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const desk = read("web/desk.html");
const script = /<script>([\s\S]*)<\/script>/.exec(desk)![1]!;
const hash = createHash("sha256").update(script).digest("base64");
writeFileSync(
  new URL("../src/assets.gen.ts", import.meta.url),
  `// scripts/assets.ts が作るファイル。直接は直さない。
export const DESK = ${JSON.stringify(desk)};
export const DESK_SCRIPT = "sha256-${hash}";
export const EMBED = ${JSON.stringify(read("web/banto.js"))};
export const GUIDE = ${JSON.stringify(read("docs/blueprint.md"))};
`,
);
