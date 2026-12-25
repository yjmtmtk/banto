import type { Reach } from "../../plugin.ts";

/** Where the background of a map comes from. Nothing is asked of any other server before a workspace names one here. */
export interface Config {
  /** true is the standard one, for the whole world. */
  map?: true | "gsi" | Copy | Own;
}
/** An area of the standard map, as a file of the workspace. banto map puts it there. */
interface Copy {
  file: string;
}
interface Own {
  url: string;
  credit: string;
  link?: string;
  max?: number;
}
/** What the page needs to know of it. */
export interface Source {
  /** One of the three: pictures by their place, what says where the vector tiles are (a TileJSON), or one file with all of them. */
  url?: string;
  tiles?: string;
  file?: string;
  credit: string | { name: string; link: string }[];
  /** The page names this one in the language of the reader. */
  gsi?: true;
  link?: string;
  min: number;
  max: number;
  /** Seen from far away it has one more source to name. */
  far?: { below: number; credit: string };
}

const KNOWN: Record<"world" | "gsi", Source> = {
  world: {
    tiles: "https://tiles.openfreemap.org/planet", min: 2, max: 19,
    credit: [{ name: "OpenFreeMap", link: "https://openfreemap.org" }, { name: "© OpenMapTiles", link: "https://www.openmaptiles.org/" }, { name: "Data from OpenStreetMap", link: "https://www.openstreetmap.org/copyright" }],
  },
  gsi: {
    url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", gsi: true, credit: "GSI Tiles (Geospatial Information Authority of Japan), with places added", link: "https://maps.gsi.go.jp/development/ichiran.html", min: 5, max: 18,
    far: { below: 9, credit: 'Shoreline data is derived from: United States. National Imagery and Mapping Agency. "Vector Map Level 0 (VMAP0)." Bethesda, MD: Denver, CO: The Agency; USGS Information Services, 1997.' },
  },
};
export const GO_ON = 'The owner\'s AI turns it on with apply: { "patch": { "plugins": { "view": { "map": true } } } }, and the guide says which others there are. Without it, places shows the points on a plain ground.';

export function sourceOf({ map }: Config): Source | null {
  if (map === undefined) return null;
  if (map === true) return KNOWN.world;
  if (map === "gsi") return KNOWN.gsi;
  if ("file" in map) { const { tiles: _, ...same } = KNOWN.world; return { ...same, file: `/files/${map.file}` }; }
  return { url: map.url, credit: map.credit, ...(map.link === undefined ? {} : { link: map.link }), min: 2, max: map.max ?? 18 };
}
/** For the policy of the page: pictures are only shown, and from anything else it reads. */
export function reachOf(config: Config): Reach {
  const { file, url, tiles } = sourceOf(config) ?? {};
  return { pictures: url ? [new URL(url).origin] : [], reads: file ? [file] : tiles ? [new URL(tiles).origin] : [] };
}
export const MAP_TYPE = "application/vnd.pmtiles";
/** The copy in this workspace, if that is where it comes from. */
export const copyOf = ({ map }: Config): string | null => (typeof map === "object" && "file" in map ? map.file : null);

export function checkMap(map: unknown, bad: (at: string, message: string) => void): void {
  if (map === undefined || map === true || map === "gsi") return;
  if (!map || typeof map !== "object" || Array.isArray(map)) return bad("map", 'map is true (the whole world), "gsi" (Japan, by its government) or { "url": "https://…/{z}/{x}/{y}.png", "credit": "…" }');
  if ("file" in map) {
    if (Object.keys(map).length > 1 || typeof map.file !== "string" || !/^file_\w+$/.test(map.file)) bad("map", 'map with a copy is { "file": "file_…" } and nothing else. banto map puts it there');
    return;
  }
  const { url, credit, link, max, ...rest } = map as Record<string, unknown>;
  for (const key of Object.keys(rest)) bad(`map.${key}`, "map takes url, credit, link and max");
  // The host must be a plain name: it goes into the policy of the page, where a star or a space would open more than one server.
  if (typeof url !== "string" || !/^https:\/\/[a-z0-9.-]+(:\d+)?\/[^\s"'<>\\]*$/i.test(url) || !URL.canParse(url) || !["{z}", "{x}", "{y}"].every((p) => url.includes(p))) bad("map.url", "url is an https address with {z}, {x} and {y} in its path");
  // Its rules want to hear from which site a picture is asked for. Browsers do not say that of a page that is kept apart from everything, as ours are.
  else if (new URL(url).hostname.endsWith("tile.openstreetmap.org")) bad("map.url", "the server of OpenStreetMap itself serves only pages that say where they are, which these do not. Take a provider of maps made from its data");
  if (typeof credit !== "string" || !credit.trim()) bad("map.credit", "credit says whose map it is, as its terms want it");
  if (link !== undefined && (typeof link !== "string" || !link.startsWith("https://"))) bad("map.link", "link is the https address of its terms");
  if (max !== undefined && !(Number.isInteger(max) && (max as number) >= 3 && (max as number) <= 22)) bad("map.max", "max is how far one can go in, 3 to 22");
}
