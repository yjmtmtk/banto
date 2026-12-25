/** Embeds the browser scripts and the guides, because Cloudflare has no files to read. */
import { readFileSync, writeFileSync } from "node:fs";

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/^\s*\/\/ include (\S+)\n/gm, (_, name) => read(`web/${name}`));
/** What goes out with every page goes without our comments and indents. Someone else's code stays as it is. */
const bare = (path: string): string => (path.endsWith("/leaflet.js") ? read(path) : read(path).replace(/^[ \t]*(\/\*[^]*?\*\/|\/\/.*)\n/gm, "").replace(/^[ \t]+/gm, ""));
const write = (path: string, values: Record<string, string | Record<string, string>>) =>
  writeFileSync(
    new URL(`../${path}`, import.meta.url),
    `// Made by scripts/assets.ts. Do not edit.\n${Object.entries(values).map(([name, from]) => `export const ${name} = ${JSON.stringify(typeof from === "string" ? read(from) : Object.fromEntries(Object.entries(from).map(([key, path]) => [key, path.startsWith("web/view/") ? bare(path) : read(path)])))};\n`).join("")}`,
  );

write("src/assets.gen.ts", { PERSON: "web/person.js", CONFIRM: "web/confirm.js", NOTIFY: "web/notify.js", DASHBOARD: "web/dashboard.js", CARD: "web/card.js", GUIDE: "docs/blueprint.md", GUIDES: { start: "docs/guides/start.md", import: "docs/guides/import.md", care: "docs/guides/care.md", shortcuts: "docs/guides/shortcuts.md", rest: "docs/rest.md" } });
write("src/plugins/site/assets.gen.ts", { EMBED: "web/banto.js", GUIDE: "docs/plugins/site.md" });
write("src/plugins/view/assets.gen.ts", { VIEW: Object.fromEntries(["core", "records", "days", "figures", "compare", "shares", "trend", "spread", "flow", "lists", "states", "plans", "trees", "paper", "maps", "leaflet", "ground", "streets", "page"].map((part) => [part, `web/view/${part}.js`])), GUIDE: "docs/plugins/view.md" });
