import type { Plugin } from "../../plugin.ts";
import { GUIDE } from "./assets.gen.ts";
import { draw, HOW } from "./draw.ts";

/** Ready-made displays: an AI says what to show, and nobody writes HTML for it. */
export const view: Plugin<Record<string, never>> = {
  name: "view",
  summary: "Shows records on a screen with ready-made displays (numbers, tables, charts, boards, calendars, Gantt charts, a record in full), without writing HTML. Add it when somebody asks to see something on a screen. It needs no settings: { \"view\": {} }.",
  guide: GUIDE,
  check: (config, _, bad) => { for (const key of Object.keys(config)) bad(key, "there is no such setting. view takes none: {}"); },
  // It reads as whoever opens it, and writes nothing. So there is nothing to decide.
  changes: (before, after) => [{ path: "", kind: !before ? "add" : !after ? "remove" : "change", careful: false }],
  cards: { how: HOW, draw },
};
