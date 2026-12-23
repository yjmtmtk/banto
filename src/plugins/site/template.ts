/**
 * Draws HTML with the same marks as web/banto.js, on the server.
 * Values go in only as text or attribute values. Only fields the workspace made from Markdown go in as HTML.
 */
import type { Data } from "../../types.ts";

export type Node = { t: "raw" | "text"; s: string } | Element;
export interface Element {
  t: "el";
  name: string;
  attrs: [name: string, value: string | null][];
  children: Node[];
  /** Whether it had a closing tag. If not, it goes out without one. */
  closed: boolean;
}

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const RAW = new Set(["script", "style", "textarea", "title"]);
const ATTR = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;

export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", "#34": '"', "#38": "&" };
const unescape = (text: string) => text.replace(/&(amp|lt|gt|quot|apos|#39|#34|#38);/g, (_, e: string) => ENTITIES[e]!);

export function parseHtml(source: string): Node[] {
  const root: Node[] = [];
  const open: Element[] = [];
  const put = (node: Node) => void (open.at(-1)?.children ?? root).push(node);
  let at = 0;
  while (at < source.length) {
    const lt = source.indexOf("<", at);
    if (lt !== at) put({ t: "text", s: source.slice(at, lt < 0 ? undefined : lt) });
    if (lt < 0) break;
    at = lt;
    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      const next = end < 0 ? source.length : end + 3;
      put({ t: "raw", s: source.slice(at, next) });
      at = next;
      continue;
    }
    const head = /^<(\/?)([a-zA-Z][\w:-]*)|^<[!?]/.exec(source.slice(at, at + 80));
    if (!head) {
      put({ t: "text", s: "<" });
      at++;
      continue;
    }
    let end = at + head[0].length;
    for (let quote = ""; end < source.length; end++) {
      const c = source[end]!;
      if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    const inside = source.slice(at + head[0].length, end);
    const whole = source.slice(at, end + 1);
    at = end + 1;
    const name = head[2]?.toLowerCase();
    if (!name) put({ t: "raw", s: whole });
    else if (head[1]) {
      const i = open.findLastIndex((e) => e.name === name);
      if (i < 0) put({ t: "raw", s: whole });
      else {
        open[i]!.closed = true;
        open.length = i;
      }
    } else {
      const attrs = [...inside.matchAll(ATTR)].map((m): [string, string | null] => [m[1]!, m[2] ?? m[3] ?? m[4] ?? null]);
      const element: Element = { t: "el", name, attrs, children: [], closed: false };
      put(element);
      if (RAW.has(name)) {
        const close = source.slice(at).search(new RegExp(`</${name}\\s*>`, "i"));
        const stop = close < 0 ? source.length : at + close;
        if (stop > at) element.children.push({ t: name === "title" || name === "textarea" ? "text" : "raw", s: source.slice(at, stop) });
        element.closed = true;
        at = close < 0 ? stop : source.indexOf(">", stop) + 1;
      } else if (!VOID.has(name)) open.push(element);
    }
  }
  return root;
}

export const attr = (e: Element, name: string) => {
  const found = e.attrs.find(([n]) => n.toLowerCase() === name);
  return found ? unescape(found[1] ?? "") : undefined;
};

export function walk(nodes: Node[], visit: (e: Element) => boolean | void) {
  for (const n of nodes) if (n.t === "el" && visit(n) !== false) walk(n.children, visit);
}

export const HOLE = /\{([A-Za-z]\w*(?:\.\w+)*)(?:\|(\w+))?\}/g;
/** {name} in a condition. Quotes around it are replaced along with it. */
export const QUOTED = /(?<q>['"]?)\{([A-Za-z]\w*(?:\.\w+)*)(?:\|\w+)?\}\k<q>/g;
export const STYLES = ["date", "datetime", "time", "number", "file", "excerpt"];

/** Names used in a template, for checking the blueprint and reading references in one go. */
export function holes(nodes: Node[]): { path: string; style?: string }[] {
  const found: { path: string; style?: string }[] = [];
  const scan = (s: string) => {
    for (const m of s.matchAll(HOLE)) found.push({ path: m[1]!, ...(m[2] ? { style: m[2] } : {}) });
  };
  for (const n of nodes) {
    if (n.t === "text") scan(n.s);
    if (n.t !== "el") continue;
    for (const [name, value] of n.attrs) {
      if (/^on/i.test(name)) continue;
      if (/^data-(html|if)$/i.test(name) && value) found.push({ path: value });
      else if (value) scan(value);
    }
    if (!lists(n) && n.name !== "template") found.push(...holes(n.children));
  }
  return found;
}

export const lists = (e: Element) => e.name !== "form" && attr(e, "data-banto") !== undefined;
export const template = (e: Element) => e.children.find((c): c is Element => c.t === "el" && c.name === "template");

export interface Context {
  record: Data | null;
  /** Fields that may go in as HTML. */
  safe: string[];
  zone: string;
  lang: string;
  list(collection: string, options: { id?: string; where?: string; sort?: string; limit?: number; expand: string[] }): { records: Data[]; html: string[] };
  query(name: string): string;
}

const read = (record: Data | null, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v !== null && typeof v === "object" && Object.hasOwn(v, k) ? (v as Data)[k] : undefined), record);

/** The first 120 characters, without Markdown marks. */
export function excerpt(value: unknown, length = 120) {
  const plain = String(value ?? "")
    .replace(/<\/?(?:strong|em|del|code|a|span|b|i)\b[^>]*>/g, "").replace(/<[^>]*>/g, " ").replace(/&(\w+|#\d+);/g, (all, e: string) => ENTITIES[e] ?? (e === "nbsp" ? " " : all))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "").replace(/[*_`~]{1,3}/g, "").replace(/\s+/g, " ").trim();
  const letters = [...plain];
  return letters.length > length ? `${letters.slice(0, length).join("")}…` : plain;
}

export function show(value: unknown, style: string | undefined, c: Pick<Context, "zone" | "lang">): string {
  if (value === null || value === undefined) return "";
  if (style === "date" || style === "datetime" || style === "time") {
    const day = /^\d{4}-\d\d-\d\d$/.test(String(value));
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) return String(value);
    const form: Intl.DateTimeFormatOptions = style === "time" ? { timeStyle: "short" } : style === "date" ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" };
    return date.toLocaleString(c.lang, { ...form, timeZone: day ? "UTC" : c.zone });
  }
  if (style === "file") return `/files/${encodeURIComponent(String(value))}`;
  if (style === "number") return Number(value).toLocaleString(c.lang);
  if (style === "excerpt") return excerpt(value);
  return Array.isArray(value) ? value.join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value);
}

export const fill = (text: string, c: Context, encode: (value: string, style?: string) => string = (v) => v) =>
  text.replace(HOLE, (_, path: string, style?: string) => encode(show(read(c.record, path), style, c), style));

/** Values go into a condition as text or numbers. What is in them is never read as an expression. */
const literal = (value: unknown) =>
  typeof value === "number" || typeof value === "boolean" ? String(value) : value === null || value === undefined ? "null" : `'${String(value).replace(/[\\']/g, "\\$&")}'`;

const LINK = /^(href|src|action|srcset|formaction|poster)$/i;
function fillAttr(name: string, value: string, c: Context): string {
  if (!c.record || !value.includes("{") || /^(on|srcdoc$)/i.test(name)) return value;
  const link = LINK.test(name);
  // A link that is only a value, like {url}, is used as it is, but only http(s) and relative addresses.
  const whole = link && /^\{[^{}]+\}$/.test(value);
  const out = fill(value, c, (v, style) =>
    escape(/^style$/i.test(name) ? v.replace(/[;:{}()\\"'<>]/g, "") : link && !whole && style !== "file" ? encodeURIComponent(v) : v));
  return whole && !/^(https?:\/\/|\/|\.|&#35;|#|[\w-]+(\/|\.|$))/i.test(out) ? "#" : out;
}

/** Finds the references to read along, from names such as session.title. */
export const expands = (nodes: Node[]) => [...new Set(holes(nodes).filter((h) => h.path.includes(".")).map((h) => h.path.split(".")[0]!))];

export function render(nodes: Node[], c: Context): string {
  return nodes.map((n) => {
    if (n.t === "el") return element(n, c);
    return n.t === "text" && c.record ? fill(n.s, c, escape) : n.s;
  }).join("");
}

function element(e: Element, c: Context): string {
  if (e.name === "template") return tag(e, e.attrs, plain(e.children));
  const condition = attr(e, "data-if");
  if (c.record && condition && !read(c.record, condition)) return "";
  const inner = lists(e) ? template(e) : undefined;
  if (inner) {
    const option = (name: string) => {
      const value = attr(e, `data-${name}`);
      return value !== undefined && c.record && name !== "where" ? fill(value, c) : value;
    };
    const where = option("where")?.replace(QUOTED, (all, _: string, path: string) => (c.record ? literal(read(c.record, path)) : all));
    const id = option("id");
    const limit = Number(option("limit"));
    const sort = option("sort");
    const { records, html } = c.list(attr(e, "data-banto")!, {
      ...(id === undefined ? {} : { id: id.startsWith("?") ? c.query(id.slice(1)) : id }),
      ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...(limit > 0 ? { limit } : {}),
      expand: [...new Set([...(option("expand")?.split(",").map((x) => x.trim()) ?? []), ...expands(inner.children)])],
    });
    const rest = e.children.filter((x) => x !== inner && (x.t !== "el" || !records.length || attr(x, "data-empty") === undefined));
    const body = render(rest, c) + records.map((record) => render(inner.children, { ...c, record, safe: html })).join("");
    return tag(e, e.attrs.filter(([n]) => !/^data-(banto|id|where|sort|limit|expand|if)$/i.test(n)).map(([n, v]) => [n, v === null ? v : fillAttr(n, v, c)]), body);
  }
  const attrs = e.attrs.map(([n, v]): [string, string | null] => [n, v === null ? v : fillAttr(n, v, c)]);
  const field = c.record ? attr(e, "data-html") : undefined;
  if (field) {
    const value = read(c.record, field);
    return tag({ ...e, closed: true }, attrs.filter(([n]) => !/^data-html$/i.test(n)), c.safe.includes(field) ? String(value ?? "") : escape(show(value, undefined, c)));
  }
  return tag(e, attrs, render(e.children, c));
}

const tag = (e: Element, attrs: Element["attrs"], body: string) =>
  `<${e.name}${attrs.map(([n, v]) => (v === null ? ` ${n}` : ` ${n}="${v.replace(/"/g, "&#34;")}"`)).join("")}>${body}${e.closed ? `</${e.name}>` : ""}`;
const plain = (nodes: Node[]): string => nodes.map((n) => (n.t === "el" ? tag(n, n.attrs, plain(n.children)) : n.s)).join("");
