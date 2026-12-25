import { escape } from "../src/reply.ts";
import type { Plugin } from "../src/plugin.ts";
import type { Data } from "../src/types.ts";

interface Config { of: string; text: string; picture?: string; words?: string }

/** A small plugin, to try what the core does for any: a list of a collection at /, and a page for each record. */
export const paper: Plugin<Config> = {
  name: "paper",
  summary: "Shows a collection at /",
  guide: 'Write `{ "of": "news", "text": "title" }`.',
  check: ({ of }, bp, bad) => void (bp.collections[of] || bad("of", "there is no such collection")),
  changes: (before, after) => [{ path: "", kind: !before ? "add" : after ? "change" : "remove", careful: false }],
  describe: ({ of }) => ({ shows: of }),
  shows: ({ words = "" }, file) => words.includes(file),
  page({ visit }, collection, id) {
    try {
      visit("get", { collection, id });
      return `/${collection}/${id}`;
    } catch {
      return null;
    }
  },
  fetch({ config: { of, text, picture, words = "" }, visit }, _, url) {
    const send = (html: string) => new Response(html, { headers: { "Content-Type": "text/html", "Cache-Control": "public, max-age=60" } });
    const one = (r: Data) => `<a href="/${of}/${r.id}">${escape(String(r[text]))}</a>${picture && r[picture] ? `<img src="/files/${r[picture]}">` : ""}`;
    if (url.pathname === "/") return send(words + (visit("find", { collection: of }).records as Data[]).map(one).join(""));
    const id = url.pathname.startsWith(`/${of}/`) && url.pathname.slice(of.length + 2);
    return id ? send(one(visit("get", { collection: of, id }).record as Data)) : null;
  },
};
