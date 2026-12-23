/** ブラウザで動く部品と手引きを、配布物に埋め込む。Cloudflare にはファイルを読む場所がないため。 */
import { readFileSync, writeFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const write = (path: string, values: Record<string, string>) =>
  writeFileSync(
    new URL(`../${path}`, import.meta.url),
    `// scripts/assets.ts が作るファイル。直接は直さない。\n${Object.entries(values).map(([name, from]) => `export const ${name} = ${JSON.stringify(read(from))};\n`).join("")}`,
  );

write("src/assets.gen.ts", { PERSON: "web/person.js", CONFIRM: "web/confirm.js", GUIDE: "docs/blueprint.md" });
write("src/plugins/site/assets.gen.ts", { EMBED: "web/banto.js", GUIDE: "docs/plugins/site.md" });
