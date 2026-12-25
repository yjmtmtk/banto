import { alike } from "../../json.ts";
import type { Plugin } from "../../plugin.ts";
import { GUIDE } from "./assets.gen.ts";
import { draw, HOW } from "./draw.ts";
import { checkMap, type Config, serverOf } from "./sources.ts";

/** Ready-made displays: an AI says what to show, and nobody writes HTML for it. */
export const view: Plugin<Config> = {
  name: "view",
  summary: "Shows records on a screen with 86 ready-made displays (numbers, tables, charts, boards, calendars, Gantt charts, maps, documents), without writing HTML. Add it when somebody asks to see something on a screen. It works without settings: { \"view\": {} }.",
  guide: GUIDE,
  check(config, _, bad) {
    for (const key of Object.keys(config)) if (key !== "map") bad(key, "there is no such setting. view takes only map");
    checkMap(config.map, bad);
  },
  // It reads as whoever opens it, and writes nothing. A server that an AI chose learns who looks at which place, so a person decides on that one.
  changes: (before, after) => {
    const own = typeof after?.map === "object" && !alike(after.map, before?.map);
    return [{ path: own ? "map" : "", kind: !before ? "add" : !after ? "remove" : "change", careful: own, ...(own ? { before: before?.map, after: after.map } : {}) }];
  },
  cards: { how: HOW, draw, pictures: serverOf },
};
