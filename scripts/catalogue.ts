/**
 * Makes the catalogue of the displays of the plugin `view`: one page for each language, catalogue/made/en.html and ja.html, that needs neither a workspace
 * nor a network. What it shows is drawn by the very code that draws in a workspace, from answers a workspace in memory gave here.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { collect } from "../catalogue/collect.ts";
import { CARD } from "../src/assets.gen.ts";
import { VERSION } from "../src/version.ts";
import type { Lang } from "../catalogue/sample.ts";

const read = (name: string) => readFileSync(new URL(`../catalogue/${name}`, import.meta.url), "utf8");
/** So that it can stand in a script without ending it. */
const safe = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

const out = new URL("../catalogue/made/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const lang of ["en", "ja"] as Lang[]) {
  const made = { ...collect(lang), version: VERSION, card: CARD, stand: read("stand.js"), town: JSON.parse(read("town.json")).tiles };
  const other = lang === "en" ? "ja" : "en";
  const page = read("page.html")
    .replaceAll("{{lang}}", lang).replaceAll("{{other}}", other).replaceAll("{{count}}", String(made.kinds.length))
    .replaceAll(/\{\{([^|{}]*)\|([^{}]*)\}\}/g, (_, en, ja) => (lang === "ja" ? ja : en))
    .replace("{{style}}", () => read("page.css"))
    .replace("{{made}}", () => safe(made))
    .replace("{{script}}", () => `${read("answers.js").replaceAll(/^export /gm, "")}\n${read("page.js").replaceAll(/^import .*\n/gm, "")}`);
  writeFileSync(new URL(`${lang}.html`, out), page);
  console.log(`catalogue/made/${lang}.html  ${made.kinds.length} displays, ${Math.round(Buffer.byteLength(page) / 1000)} kB`);
}
