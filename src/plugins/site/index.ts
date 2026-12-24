import type { Plugin } from "../../plugin.ts";
import { GUIDE } from "./assets.gen.ts";
import { changes, check, inspect, names, notes, type Site } from "./check.ts";
import { handlePages, pageOf } from "./pages.ts";

/** Serves a website. Together with the core this is Banto CMS. */
export const site: Plugin<Site> = {
  name: "site",
  summary: "Serves a website at the workspace's URL (pages, forms, RSS, sitemap). Also has banto.js, for showing records on a site you already have.",
  guide: GUIDE,
  check,
  notes,
  inspect,
  changes,
  describe: ({ pages = {} }) => ({ pages: Object.entries(pages).map(([path, p]) => (p.title ? `${path}（${p.title}）` : path)) }),
  shows: ({ pages = {} }, file) => Object.values(pages).some((p) => p.html?.includes(file) || p.image?.includes(file)),
  page: pageOf,
  names,
  fetch: handlePages,
};
