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
  /** The opening tag as it was written. It goes out like this unless a value goes in. */
  source: string;
  children: Node[];
  /** Whether it had a closing tag. If not, it goes out without one. */
  closed: boolean;
}

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const RAW = new Set(["script", "style", "textarea", "title"]);
/** Shapes of an SVG end like this: <path d="…"/>. In <a href=/news/> the slash belongs to the value. */
const ENDED = /(?:^|["'\s]|\s[^\s=]+)\/\s*$/;
/** Deeper elements stand side by side here. They come out as they were written all the same. */
const DEEP = 300;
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
      const element: Element = { t: "el", name, attrs, source: whole, children: [], closed: false };
      put(element);
      if (RAW.has(name)) {
        const close = source.slice(at).search(new RegExp(`</${name}\\s*>`, "i"));
        const stop = close < 0 ? source.length : at + close;
        if (stop > at) element.children.push({ t: name === "title" || name === "textarea" ? "text" : "raw", s: source.slice(at, stop) });
        element.closed = true;
        at = close < 0 ? stop : source.indexOf(">", stop) + 1;
      } else if (!VOID.has(name) && !ENDED.test(inside) && open.length < DEEP) open.push(element);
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
export const STYLES = ["date", "day", "datetime", "time", "number", "file", "excerpt", "label"];

/** Within data-each="photos", {item.size} is the size of one of the photos. */
const within = (path: string, each: string | undefined) => (each !== undefined && /^item(\.|$)/.test(path) ? each + path.slice(4) : path);
/** photos.0 is the first of the photos. */
const ONE_OF = /^(\w+)\.\d+(?=\.|$)/;

export interface Hole {
  /** From the record on. Within data-each="photos", {item} is found as photos, with one. */
  path: string;
  style?: string;
  /** What data-each repeats over, or what stands for one of them. */
  as?: "each" | "one";
  /** It only decides whether something is there. */
  test?: true;
}
/** Names used in a template, for checking the blueprint and reading references in one go. */
export function holes(nodes: Node[], around?: string): Hole[] {
  const found: Hole[] = [];
  let each = around;
  const add = (path: string, more: Partial<Hole> = {}) => {
    const full = within(path, each).replace(ONE_OF, "$1");
    found.push({ path: full, ...(full === path ? {} : { as: "one" as const }), ...more });
  };
  const scan = (s: string) => {
    for (const m of s.matchAll(HOLE)) add(m[1]!, m[2] ? { style: m[2] } : {});
  };
  for (const n of nodes) {
    if (n.t === "text") scan(n.s);
    if (n.t !== "el") continue;
    each = around;
    const several = attr(n, "data-each");
    if (several) {
      add(several, { as: "each" });
      each = within(several, around);
    }
    for (const [name, value] of n.attrs) {
      if (/^(on|data-each$)/i.test(name) || !value) continue;
      if (/^data-(html|if)$/i.test(name)) add(value.replace(/^!/, ""), /if$/i.test(name) ? { test: true } : {});
      else scan(value);
    }
    if (!lists(n) && n.name !== "template") found.push(...holes(n.children, each));
    each = around;
  }
  return found;
}

export const lists = (e: Element) => e.name !== "form" && attr(e, "data-banto") !== undefined;
export const template = (e: Element) => e.children.find((c): c is Element => c.t === "el" && c.name === "template");

export type Labels = Record<string, Record<string, string>>;
export interface Context {
  record: Data | null;
  /** Fields that may go in as HTML. */
  safe: string[];
  zone: string;
  lang: string;
  /** The words for the options of a field, for |label. */
  labels: Labels;
  /** What {item} is one of. */
  each?: string;
  /** Where files are, when the page is somewhere else. */
  base: string;
  /** How much what repeats may still add to the page. */
  room: { left: number };
  /** Where the lists that go on with "more" are now, and the link to what follows. Lists inside others have none. */
  turns: { count: number; link(name: string, next: string): string } | null;
  /** null when the question was refused. That is not the same as nothing there. */
  list(collection: string, options: { id?: string; where?: string; sort?: string; limit?: number; expand: string[]; after?: string }): { records: Data[]; html: string[]; labels: Labels; next?: string | null } | null;
  query(name: string): string;
}

const read = (record: Data | null, path: string): unknown =>
  path.split(".").reduce<unknown>(step, record);
/** Of several, the step leads to that of each. */
const step = (v: unknown, k: string): unknown =>
  v === null || typeof v !== "object" ? undefined : Object.hasOwn(v, k) ? (v as Data)[k] : Array.isArray(v) && !/^\d+$/.test(k) ? v.map((one) => step(one, k)).filter((one) => one !== null && one !== undefined) : undefined;

/** The first 120 characters, without Markdown marks. */
export function excerpt(value: unknown, length = 120) {
  const plain = String(value ?? "")
    .replace(/<\/?(?:strong|em|del|code|a|span|b|i)\b[^>]*>/g, "").replace(/<[^>]*>/g, " ").replace(/&(\w+|#\d+);/g, (all, e: string) => ENTITIES[e] ?? (e === "nbsp" ? " " : all))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "").replace(/[*_`~]{1,3}/g, "").replace(/\s+/g, " ").trim();
  const letters = [...plain];
  return letters.length > length ? `${letters.slice(0, length).join("")}…` : plain;
}

export function show(value: unknown, style: string | undefined, c: Pick<Context, "zone" | "lang" | "labels" | "base">, path = ""): string {
  if (value === null || value === undefined) return "";
  if (style === "label") {
    const words = c.labels[path] ?? {};
    return [value].flat().map((v) => (Object.hasOwn(words, String(v)) ? words[String(v)]! : show(v, undefined, c))).join(", ");
  }
  if (style === "date" || style === "day" || style === "datetime" || style === "time") {
    const day = /^\d{4}-\d\d-\d\d$/.test(String(value));
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) return String(value);
    const form: Intl.DateTimeFormatOptions = style === "time" ? { timeStyle: "short" } : style === "day" ? { day: "numeric", month: "short" } : style === "date" ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" };
    return date.toLocaleString(c.lang, { ...form, timeZone: day ? "UTC" : c.zone });
  }
  if (style === "file") return `${c.base}/files/${encodeURIComponent(String(value))}`;
  if (style === "number") return Number(value).toLocaleString(c.lang);
  if (style === "excerpt") return excerpt(value);
  return Array.isArray(value) ? value.join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value);
}

export const fill = (text: string, c: Context, encode: (value: string, style?: string) => string = (v) => v) =>
  text.replace(HOLE, (_, path: string, style?: string) => encode(show(read(c.record, path), style, c, within(path, c.each).replace(ONE_OF, "$1")), style));

/** Addresses of the workspace inside HTML made from Markdown, for a page that is somewhere else. */
export const absolute = (html: string, base: string) => (base ? html.replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${base}/`) : html);

/** Whether data-if="field" keeps the element. An empty list is empty too, and with ! it is the other way around. */
const holds = (record: Data, condition: string) => {
  const value = read(record, condition.replace(/^!/, ""));
  return condition.startsWith("!") !== (Array.isArray(value) ? value.length > 0 : !!value);
};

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

/** Finds what stands before a dot, such as session in session.title: the references to read along, and lists. */
export const expands = (nodes: Node[]) => [...new Set(holes(nodes).filter((h) => h.path.includes(".")).map((h) => h.path.split(".")[0]!))];

/** Draws what repeats, as long as there is room. A page made of loops in loops must not grow without end. */
const repeat = <T>(items: T[], c: Context, draw: (item: T) => string) =>
  items.map((item) => {
    if (c.room.left <= 0) return "";
    const html = draw(item);
    c.room.left -= html.length + 100;
    return html;
  }).join("");

const RECORDS = "<!--records-->";
const goesOn = (e: Element) => e.name === "a" && attr(e, "data-more") !== undefined;
/** The part of a list that shows <a data-more>, such as a row of a table around it. */
export const moreOf = (e: Element) => e.children.find((x): x is Element => {
  let found = x.t === "el" && goesOn(x);
  if (x.t === "el" && x.name !== "template") walk([x], (y) => lists(y) ? false : void (found ||= goesOn(y)));
  return found;
});
const linked = (e: Element, href: string): Element => ({
  ...e, attrs: goesOn(e) ? [...e.attrs.filter(([n]) => !/^href$/i.test(n)), ["href", escape(href)]] : e.attrs,
  // The tag as it was written no longer holds.
  source: goesOn(e) ? "" : e.source, children: e.children.map((x) => (x.t === "el" ? linked(x, href) : x)),
});

export function render(nodes: Node[], c: Context): string {
  return nodes.map((n) => {
    if (n.t === "el") return element(n, c);
    return n.t === "text" && c.record ? fill(n.s, c, escape) : n.s;
  }).join("");
}

function element(e: Element, c: Context, single = false): string {
  if (e.name === "template") return tag(e, e.attrs, plain(e.children));
  const several = single || !c.record ? undefined : attr(e, "data-each");
  if (several) {
    const each = within(several, c.each);
    // The name item now stands for one of these, so what it was before is no longer HTML.
    const safe = c.safe.filter((name) => name !== "item");
    return repeat([read(c.record, several) ?? []].flat(), c, (item) => element(e, { ...c, record: { ...c.record, item }, each, safe }, true));
  }
  const condition = attr(e, "data-if");
  if (c.record && condition && !holds(c.record, condition)) return "";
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
    const more = moreOf(e);
    const name = more && c.turns ? `more${++c.turns.count > 1 ? c.turns.count : ""}` : undefined;
    const after = name && c.query(name);
    const found = c.list(attr(e, "data-banto")!, {
      ...(id === undefined ? {} : { id: id.startsWith("?") ? c.query(id.slice(1)) : id }),
      ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...(limit > 0 ? { limit } : {}), ...(after ? { after } : {}),
      expand: [...new Set([...(option("expand")?.split(",").map((x) => x.trim()) ?? []), ...expands(inner.children)])],
    });
    const { records, html, labels } = found ?? { records: [], html: [], labels: {} };
    const rest = e.children.filter((x) => x !== inner && x !== more && (x.t !== "el" || (found && !records.length) || attr(x, "data-empty") === undefined));
    const { each: _, ...own } = c;
    const body = render(rest, c) + (name ? RECORDS : "") + repeat(records, c, (record) => render(inner.children, { ...own, turns: null, record, safe: html, labels }));
    const attrs = filled(e, c, /^data-(banto|id|where|sort|limit|expand|if|each)$/i);
    if (!name) return tag(e, attrs, body);
    // banto.js finds here where the records begin, and puts the next ones behind them.
    const anchor = attr(e, "id");
    const next = found?.next ? render([linked(more!, c.turns!.link(name, found.next) + (anchor ? `#${encodeURIComponent(anchor)}` : ""))], c) : "";
    return tag(e, [...attrs, ["data-list", name]], body + next);
  }
  const attrs = filled(e, c, c.record ? /^data-(if|each)$/i : /^$/);
  const field = c.record ? attr(e, "data-html") : undefined;
  if (field) {
    const value = read(c.record, field);
    return tag({ ...e, closed: true }, attrs.filter(([n]) => !/^data-html$/i.test(n)), c.safe.includes(field) ? absolute(String(value ?? ""), c.base) : escape(show(value, undefined, c)));
  }
  return tag(e, attrs, render(e.children, c));
}

/** The attributes with their values in. What nothing changes stays the same array, so that the tag goes out as it was written. */
function filled(e: Element, c: Context, without: RegExp): Element["attrs"] {
  const attrs = e.attrs.filter(([n]) => !without.test(n)).map(([n, v]): [string, string | null] => [n, v === null ? v : fillAttr(n, v, c)]);
  return attrs.length === e.attrs.length && attrs.every(([, v], i) => v === e.attrs[i]![1]) ? e.attrs : attrs;
}
const tag = (e: Element, attrs: Element["attrs"], body: string) =>
  attrs === e.attrs && e.source ? `${e.source}${body}${e.closed ? `</${e.name}>` : ""}` :
  `<${e.name}${attrs.map(([n, v]) => (v === null ? ` ${n}` : ` ${n}="${v.replace(/"/g, "&#34;")}"`)).join("")}>${body}${e.closed ? `</${e.name}>` : ""}`;
const plain = (nodes: Node[]): string => nodes.map((n) => (n.t === "el" ? tag(n, n.attrs, plain(n.children)) : n.s)).join("");
