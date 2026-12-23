import type { Plugin } from "../../plugin.ts";
import { GUIDE } from "./assets.gen.ts";
import { changes, check, notes, type Site } from "./check.ts";
import { handlePages } from "./pages.ts";

/** サイトを出す部品。芯と合わせたものを、Banto CMS と呼ぶ。 */
export const site: Plugin<Site> = {
  name: "site",
  summary: "店の URL で Web サイトを出す（ページ、フォーム、RSS、サイトマップ）。すでにあるサイトに載せる部品（banto.js）もここにある。",
  guide: GUIDE,
  check,
  notes,
  changes,
  describe: ({ pages = {} }) => ({ pages: Object.entries(pages).map(([path, p]) => (p.title ? `${path}（${p.title}）` : path)) }),
  shows: ({ pages = {} }, file) => Object.values(pages).some((p) => p.html?.includes(file) || p.image?.includes(file)),
  fetch: handlePages,
};
