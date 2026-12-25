import { fail } from "../../errors.ts";
import type { Command } from "../../plugin.ts";
import type { Data } from "../../types.ts";
import { areaOf, newest, region } from "./region.ts";
import { copyOf, MAP_TYPE } from "./sources.ts";

const GB = 1e9;
/** What Cloudflare takes for R2, in dollars for a GB and month, and how much is free. */
const [PRICE, FREE] = [0.015, 10];
const sizeOf = (bytes: number) => (bytes < GB ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / GB).toFixed(1)} GB`);

/** Where the map comes from: from OpenFreeMap, as usual, or from a copy in the workspace. Whichever it is, the views stay as they are. */
export const mapCommand: Command = {
  help: `Map:  banto map japan              keeps the map of an area in the workspace itself: says how large it is, and does it with --yes
      banto map 139.5,35.5,140,35.9     any area: west,south,east,north. banto map world is all of it. The same again later brings the newest
      banto map off                     back to the map of OpenFreeMap`,
  async run({ words, yes, local, ask, send }) {
    const plugins = ((await ask("blueprint", {})).blueprint as Data).plugins as Record<string, { map?: true }> | undefined;
    const has = plugins?.view ?? {};
    const copy = copyOf(has);
    // A patch leaves what it does not name, so what stood there before is taken out by name.
    const old = typeof has.map === "object" ? Object.fromEntries(Object.keys(has.map as Data).map((k) => [k, null])) : {};
    const set = async (map: unknown, reason: string) => ask("apply", { patch: { plugins: { view: { map } } }, reason });
    if (!words.length) {
      return { answer: { map: has.map ?? "off", means: copy ? "The map comes from a copy in this workspace." : has.map === undefined ? 'No map with streets yet. "map": true in the settings of view turns on the one of OpenFreeMap.' : "The map comes from another server. banto map japan would keep a copy here instead: nobody else learns then who looks where, and it stays when that server stops." } };
    }
    if (words[0] === "off") {
      if (words.length > 1) return fail("invalid", `"${words[1]}" is left over`);
      if (!copy) return { answer: { map: has.map ?? "off", means: "There is no copy in this workspace." } };
      return { op: "apply", answer: { ...(await set(true, "The map comes from OpenFreeMap again")), message: `The copy, ${copy}, is not used any more and goes by itself after a while. banto delete-file ${copy} deletes it at once.` } };
    }
    const area = areaOf(words);
    const world = await newest();
    const { size, read } = await region(world, area);
    const name = `map ${words.join(" ")} ${world.day}.pmtiles`;
    const files = (await ask("files", { largest: true, limit: 50 })).files as { id: string; name: string }[];
    if (copy && files.some((f) => f.id === copy && f.name === name)) return { answer: { map: { file: copy }, means: "This copy is the newest there is." } };
    if (!yes) {
      const monthly = (size / GB) * PRICE;
      return { answer: {
        area: words.join(" "), of: `${world.day.slice(0, 4)}-${world.day.slice(4, 6)}-${world.day.slice(6)}`, size: sizeOf(size),
        costs: local ? "Only the room on this computer." : `On Cloudflare the first ${FREE} GB of all files are free. Beyond them about ${monthly < 0.01 ? "one cent" : `${monthly.toFixed(2)} dollars`} a month. Another store has its own prices.`,
        next: `Nothing has happened yet. banto map ${words.join(" ")} --yes copies it. If it stops, the same command goes on. banto map off goes back.`,
      } };
    }
    const { file } = (await send({ name, type: MAP_TYPE, size, mark: name, read })) as { file: { id: string } };
    return { op: "apply", answer: { ...(await set({ ...old, file: file.id }, `The map (${words.join(" ")}) comes from a copy in the workspace`)), message: `${sizeOf(size)} copied. All maps show it from now on. Outside of the area only large places are drawn.${copy ? ` The copy before, ${copy}, goes by itself after a while.` : ""}` } };
  },
};
