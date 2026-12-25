/** Where the background of a map comes from. Nothing is asked of any other server before a workspace names one here. */
export interface Config {
  map?: "gsi" | Own;
}
interface Own {
  url: string;
  credit: string;
  link?: string;
  max?: number;
}
/** What the page needs to know of it. */
export interface Source {
  url: string;
  credit: string;
  /** The page names this one in the language of the reader. */
  gsi?: true;
  link?: string;
  min: number;
  max: number;
  /** Seen from far away it has one more source to name. */
  far?: { below: number; credit: string };
}

const KNOWN: Record<"gsi", Source> = {
  gsi: {
    url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", gsi: true, credit: "GSI Tiles (Geospatial Information Authority of Japan), with places added", link: "https://maps.gsi.go.jp/development/ichiran.html", min: 5, max: 18,
    far: { below: 9, credit: 'Shoreline data is derived from: United States. National Imagery and Mapping Agency. "Vector Map Level 0 (VMAP0)." Bethesda, MD: Denver, CO: The Agency; USGS Information Services, 1997.' },
  },
};
export const GO_ON = 'The owner\'s AI adds one with apply: { "patch": { "plugins": { "view": { "map": "gsi" } } } } for Japan, and the guide says how to name another. Without it, places shows the points on a plain ground.';

export function sourceOf({ map }: Config): Source | null {
  if (map === undefined) return null;
  if (typeof map === "string") return KNOWN[map];
  return { url: map.url, credit: map.credit, ...(map.link === undefined ? {} : { link: map.link }), min: 2, max: map.max ?? 18 };
}
/** The server of it, for the policy of the page. */
export const serverOf = (config: Config): string[] => { const source = sourceOf(config); return source ? [new URL(source.url).origin] : []; };

export function checkMap(map: unknown, bad: (at: string, message: string) => void): void {
  if (map === undefined || map === "gsi") return;
  if (!map || typeof map !== "object" || Array.isArray(map)) return bad("map", 'map is "gsi" (Japan) or { "url": "https://…/{z}/{x}/{y}.png", "credit": "…" }');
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
