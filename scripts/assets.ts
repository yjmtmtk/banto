/** Embeds the browser scripts and the guides, because Cloudflare has no files to read. */
import { readFileSync, writeFileSync } from "node:fs";

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/^\s*\/\/ include (\S+)\n/gm, (_, name) => read(`web/${name}`));
const write = (path: string, values: Record<string, string>) =>
  writeFileSync(
    new URL(`../${path}`, import.meta.url),
    `// Made by scripts/assets.ts. Do not edit.\n${Object.entries(values).map(([name, from]) => `export const ${name} = ${JSON.stringify(read(from))};\n`).join("")}`,
  );

write("src/assets.gen.ts", { PERSON: "web/person.js", CONFIRM: "web/confirm.js", GUIDE: "docs/blueprint.md" });
write("src/plugins/site/assets.gen.ts", { EMBED: "web/banto.js", GUIDE: "docs/plugins/site.md" });
