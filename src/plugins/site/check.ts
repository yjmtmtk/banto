import { canonical, normalizePermission } from "../../blueprint.ts";
import { BantoError } from "../../errors.ts";
import { actorVar, compile, scope } from "../../expr.ts";
import { CORE_PATH, type PluginChange } from "../../plugin.ts";
import { Params } from "../../sql.ts";
import { type Blueprint, type Field, isComputed, isSystemField } from "../../types.ts";
import { attr, type Element, expands, holes, lists, type Node, parseHtml, QUOTED, STYLES, template, walk as elements } from "./template.ts";

/** One page of the site, drawn only from what a visitor without a key can see. */
export interface Page {
  title?: string;
  description?: string;
  /** The picture shown when the page is shared. */
  image?: string;
  html?: string;
  /** The collection a path like "/news/{id}" picks one record from. */
  of?: string;
  noindex?: boolean;
  /** Changing it asks a person. */
  ask?: true;
  /** Serves RSS of this collection instead of HTML. The rest are names of its fields. */
  feed?: string;
  item?: string;
  body?: string;
  date?: string;
  link?: string;
}
/** The settings of this plugin. */
export interface Site {
  pages?: Record<string, Page>;
}
type Bad = (at: string, message: string) => void;

const TEXTS = ["title", "description", "image", "html", "of", "feed", "item", "body", "date", "link"];
const FLAGS = ["noindex", "ask"];

export function check(site: Site, bp: Blueprint, bad: Bad) {
  for (const key of Object.keys(site)) if (key !== "pages") bad(key, "there is no such setting (you can use: pages)");
  const pages = site.pages ?? {};
  if (typeof pages !== "object" || Array.isArray(pages)) return bad("pages", "must be an object");
  const has = (collection: string, field: string) => !!bp.collections[collection]?.fields[field] || isSystemField(field);
  for (const [route, page] of Object.entries(pages)) {
    const at = `pages.${route}`;
    if (route !== "*" && !/^\/(?:[^\s/?#{}"<>%\\]+|\{[A-Za-z]\w*\})?(?:\/(?:[^\s/?#{}"<>%\\]+|\{[A-Za-z]\w*\}))*$/.test(route)) {
      bad(at, 'a path is written like "/news" or "/news/{id}". The frame around every page is "*"');
      continue;
    }
    if (CORE_PATH.test(route) || /^\/(banto\.js|robots\.txt|sitemap\.xml)$/.test(route)) bad(at, "this path belongs to the workspace itself");
    if (!page || typeof page !== "object" || Array.isArray(page)) {
      bad(at, "must be an object");
      continue;
    }
    const wrong = Object.entries(page).filter(([key, value]) => {
      const want = TEXTS.includes(key) ? "string" : FLAGS.includes(key) ? "boolean" : null;
      if (want === null) bad(`${at}.${key}`, `there is no such setting (you can use: ${[...TEXTS, ...FLAGS].join(", ")})`);
      else if (typeof value !== want) bad(`${at}.${key}`, `must be ${want}`);
      return typeof value !== want;
    });
    if (wrong.length) continue;
    const params = [...route.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    if (page.feed !== undefined) {
      if (!bp.collections[page.feed]) bad(`${at}.feed`, `there is no collection "${page.feed}"`);
      else for (const key of ["item", "body", "date"] as const) {
        const field = page[key] ?? (key === "item" ? "title" : undefined);
        if (field && !has(page.feed, field)) bad(`${at}.${key}`, `${page.feed} has no field ${field}`);
      }
      if (page.link && !Object.entries(pages).some(([r, p]) => r === page.link && p.of === page.feed)) bad(`${at}.link`, `there is no page "${page.link}" for one record of ${page.feed}`);
      if (page.html !== undefined || page.of !== undefined || params.length) bad(at, "a page with feed cannot have html or of");
      continue;
    }
    if (page.html === undefined) bad(`${at}.html`, "is required");
    if ((page.html?.length ?? 0) > 200_000) bad(`${at}.html`, "can have at most 200,000 characters");
    if (route === "*") {
      if (!page.html?.includes("{content}")) bad(`${at}.html`, "needs {content} where each page goes");
      if (page.of) bad(`${at}.of`, "does not work on the frame");
    }
    if (params.length > 1 || (params.length === 1) !== (page.of !== undefined)) bad(at, 'of goes with a path that has exactly one { }, such as "/news/{id}"');
    if (page.of !== undefined && !bp.collections[page.of]) {
      bad(`${at}.of`, `there is no collection "${page.of}"`);
      continue;
    }
    if (page.of && params[0] && !has(page.of, params[0])) bad(at, `${page.of} has no field ${params[0]}`);
    for (const key of ["title", "description", "image"] as const)
      if (page[key]) blanks(bp, `${at}.${key}`, [{ t: "text", s: page[key] }], page.of ?? null, bad);
    if (page.html) blanks(bp, `${at}.html`, parseHtml(route === "*" ? page.html.replace("{content}", "") : page.html), page.of ?? null, bad);
  }
}

const several = (field: Field) => field.type === "list" || ("multiple" in field && !!field.multiple);

/** Whether every { } and every list in the template names fields that exist. */
function blanks(bp: Blueprint, at: string, nodes: Node[], collection: string | null, bad: Bad, inside = false) {
  if (collection) {
    const fields = bp.collections[collection]!.fields;
    for (const { path, style, as } of holes(nodes)) {
      const [name, next, ...more] = path.split(".") as [string, ...string[]];
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (as === "each") {
        if (!field || next !== undefined || !several(field)) bad(at, `data-each="${path}": must be a field of ${collection} that holds several, a list or one with multiple`);
        continue;
      }
      const steps = field?.type === "ref" ? bp.collections[field.to]?.fields : field?.type === "list" ? field.fields : undefined;
      if (field && as === "one" && !several(field)) bad(at, `${name} holds one value, so {${name}.0} is nothing`);
      else if (!field && !isSystemField(name)) bad(at, `{${path}}: ${collection} has no field ${name}`);
      else if (next !== undefined && (!steps || more.length || !(steps[next] || (field!.type === "ref" && isSystemField(next)))))
        bad(at, as === "one" ? `data-each="${name}": there is no ${[next, ...more].join(".")} in one of ${name}` : `{${path}}: ${steps && !more.length ? `there is no ${next} in ${name}` : "only one step along a reference works (such as session.title)"}`);
      if (style && !STYLES.includes(style)) bad(at, `{${path}|${style}}: the forms are ${STYLES.join(", ")}`);
    }
  }
  elements(nodes, (e) => {
    if (!lists(e)) {
      if (attr(e, "data-more") !== undefined) bad(at, "data-more: goes inside the element with data-banto, beside its <template>");
      return e.name !== "template";
    }
    const from = attr(e, "data-banto")!;
    const inner = template(e);
    if (!bp.collections[from]) return void bad(at, `data-banto="${from}": there is no such collection`), false;
    if (!inner) return void bad(at, `data-banto="${from}": needs a <template> inside`), false;
    elements(e.children, (x) => {
      if (x.name === "template" || lists(x)) return false;
      if (attr(x, "data-more") === undefined) return;
      if (x.name !== "a") bad(at, `data-more: write it on a link, as in <a data-more>More</a>, not on <${x.name}>`);
      else if (inside) bad(at, "data-more: a list inside another cannot go on. Link to a page of its own");
    });
    const where = attr(e, "data-where")?.replace(QUOTED, "null");
    for (const source of [where, ...(attr(e, "data-sort")?.split(",").map((s) => s.trim().replace(/^-/, "")) ?? [])])
      if (source)
        try {
          compile(source, scope({ blueprint: bp, params: new Params(), now: new Date(0), vars: { actor: actorVar({ id: "x", name: "x", role: "public", kind: "public" }) }, row: { collection: from, alias: "r" } }));
        } catch (error) {
          if (!(error instanceof BantoError)) throw error;
          bad(at, `data-banto="${from}": ${error.message}`);
        }
    for (const name of attr(e, "data-expand")?.split(",").map((s) => s.trim()) ?? [])
      if (bp.collections[from]!.fields[name]?.type !== "ref") bad(at, `data-banto="${from}": ${name} is not a reference`);
    blanks(bp, at, inner.children, from, bad, true);
    return false;
  });
}

const granted = (bp: Blueprint, collection: string, verb: "read" | "create") => {
  const role = bp.roles?.public;
  const can = role?.can?.[collection] ?? role?.can?.["*"];
  return typeof can === "object" ? normalizePermission(can[verb]) : can === true || (can === "read" && verb === "read") ? {} : null;
};

/** The fields addresses go by: those in the paths of pages, and for other sites whatever only one record can have. */
export function names({ pages = {} }: Site, bp: Blueprint): { collection: string; field: string }[] {
  const used = new Set(Object.entries(pages).flatMap(([route, { of }]) => (of ? [`${of}.${/\{(\w+)\}/.exec(route)?.[1]}`] : [])));
  return Object.entries(bp.collections).flatMap(([collection, { fields }]) => granted(bp, collection, "read")
    ? Object.entries(fields).filter(([field, f]) => f.type === "text" && (f.unique || used.has(`${collection}.${field}`))).map(([field]) => ({ collection, field })) : []);
}

/** What visitors would miss. Collects sentences, each about one route. */
function visitors(bp: Blueprint, found: Set<string>) {
  const role = bp.roles?.public;
  const grant = (collection: string, verb: "read" | "create") => granted(bp, collection, verb);
  const look = (route: string, collection: string, nodes: Node[]) => {
    const seen = grant(collection, "read");
    if (!seen) return void found.add(`${route}: visitors (public) cannot read ${collection}, so nothing shows`);
    for (const { path, style, as, test } of holes(nodes)) {
      const name = path.split(".")[0]!;
      const field = bp.collections[collection]!.fields[name];
      if (field && !as && !test && path === name && several(field) && (field.type === "list" || field.type === "ref" || (style && style !== "label"))) found.add(`${route}: ${name} of ${collection} holds several, so {${path}${style ? `|${style}` : ""}} shows nothing useful. Repeat an element with data-each="${name}" and use {item}, or take the first with {${name}.0${style ? `|${style}` : ""}}`);
      if (seen.fields && name !== "id" && !seen.fields.includes(name)) found.add(`${route}: visitors (public) cannot read ${collection}.${name}, so it is empty`);
    }
  };
  const form = (route: string, e: Element) => {
    const [run, create] = [attr(e, "data-banto-run"), attr(e, "data-banto-create")];
    const action = run === undefined ? undefined : bp.actions?.[run];
    const what = run ?? create!;
    if (run !== undefined ? !action : !bp.collections[what]) return void found.add(`${route}: the form names ${what}, and there is no such ${run === undefined ? "collection" : "action"}`);
    const may = run === undefined ? grant(what, "create") : role?.run?.[what] || role?.run?.["*"];
    if (!may) found.add(`${route}: visitors (public) may not ${run === undefined ? "create in" : "run"} ${what}, so the form is refused`);
    const fields = action ? { ...(action.input ?? {}), ...(action.on && !bp.collections[action.on]?.single ? { id: { type: "text", required: true } as Field } : {}) } : bp.collections[what]!.fields;
    const allowed = typeof may === "object" && may && "fields" in may ? (may.fields as string[] | undefined) : undefined;
    const names = new Set<string>();
    elements(e.children, (i) => {
      const name = ["input", "select", "textarea", "button"].includes(i.name) ? attr(i, "name") : undefined;
      if (name) names.add(name);
    });
    for (const name of names) {
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (!field) found.add(`${route}: ${what} takes no "${name}", so the form is refused (it takes ${Object.keys(fields).filter((n) => !isComputed(fields[n]!) && !fields[n]!.locked).join(", ")})`);
      else if (isComputed(field) || field.locked || (allowed && !allowed.includes(name))) found.add(`${route}: visitors may not fill in ${what}.${name}, so the form is refused`);
      else if (field.type === "file" && !role?.upload) found.add(`${route}: visitors (public) may not send files, which ${name} needs`);
    }
    for (const [name, field] of Object.entries(fields))
      if (field.required && field.default === undefined && !isComputed(field) && !names.has(name)) found.add(`${route}: the form has no "${name}", which ${what} requires`);
  };
  const nested = (route: string, nodes: Node[]) => elements(nodes, (e) => {
    if (e.name === "form" && (attr(e, "data-banto-run") !== undefined || attr(e, "data-banto-create") !== undefined)) form(route, e);
    const inner = lists(e) ? template(e) : undefined;
    if (!inner || !bp.collections[attr(e, "data-banto")!]) return;
    look(route, attr(e, "data-banto")!, inner.children);
    nested(route, inner.children);
    return false;
  });
  return { look, nested };
}

/** Not mistakes, but the page will not work as meant: it uses what visitors cannot see or send. */
export function notes(site: Site, bp: Blueprint): string[] {
  const found = new Set<string>();
  const { look, nested } = visitors(bp, found);
  for (const [route, page] of Object.entries(site.pages ?? {})) {
    if (page.feed) {
      look(route, page.feed, [{ t: "text", s: [page.item ?? "title", page.body, page.date].filter(Boolean).map((f) => `{${f}}`).join("") }]);
      continue;
    }
    const nodes = parseHtml(page.html ?? "");
    if (page.of) look(route, page.of, [...nodes, { t: "text", s: [page.title, page.description, page.image].join(" ") }]);
    nested(route, nodes);
  }
  return [...found];
}

/** Checks HTML that lives on another site, and uses banto.js or is sent through /draw. */
export function inspect(_: Site, bp: Blueprint, html: string, of?: string): { problems: string[]; notes: string[] } {
  const nodes = parseHtml(html);
  const found = new Set<string>();
  const along = new Set<string>();
  let [parts, forms, script] = [0, false, false];
  elements(nodes, (e) => {
    if (["data-banto-run", "data-banto-create"].some((name) => attr(e, name) !== undefined)) forms = !!++parts;
    if (attr(e, "data-banto") !== undefined) parts++;
    const inner = lists(e) ? template(e) : undefined;
    const from = bp.collections[attr(e, "data-banto") ?? ""];
    if (inner && from && !of) {
      const named = (attr(e, "data-expand") ?? "").split(",").map((s) => s.trim());
      const missing = expands(inner.children).filter((name) => from.fields[name]?.type === "ref" && !named.includes(name));
      if (missing.length) along.add(`data-banto="${attr(e, "data-banto")}": needs data-expand="${[...named.filter(Boolean), ...missing].join(",")}" for the browser to show ${missing.join(", ")}`);
    }
    if (e.name === "script" && /\/banto\.js(\?|$)/.test(attr(e, "src") ?? "")) script = true;
    if (attr(e, "data-banto") !== undefined && !lists(e)) found.add(`data-banto="${attr(e, "data-banto")}": needs a <template> directly inside`);
  });
  if (!parts && !of) return { notes: [], problems: ["Nothing here uses Banto. This checks the HTML of another website; plan and apply check the workspace itself. A list is data-banto=\"collection\" with a <template> inside, a form is data-banto-run or data-banto-create"] };
  const tag = '<script src="https://your-workspace.example/banto.js" defer></script>';
  const notes: string[] = [];
  // Lists are drawn by banto.js or by /draw, and the page does not say which. A form always needs the script.
  if (script) for (const line of along) found.add(line);
  else if (forms) found.add(`The page does not load banto.js from the workspace, so its form sends nothing. Add ${tag}`);
  else if (!of) notes.push(`The page does not load banto.js from the workspace. That is right when a server of the site sends it through POST /draw. Otherwise nothing shows: add ${tag}`);
  blanks(bp, "page", nodes, of ?? null, (_at, message) => void found.add(message));
  const seen = visitors(bp, found);
  if (of) seen.look("page", of, nodes);
  seen.nested("page", nodes);
  return { problems: [...found].map((line) => line.replace(/^page: /, "")), notes };
}

/** A page can go back to an earlier version, so changing it does not ask. Only pages marked with ask do. */
export function changes(before: Site | null, after: Site | null): PluginChange[] {
  const [a, b] = [before?.pages ?? {}, after?.pages ?? {}];
  const found = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((route) => canonical(a[route]) !== canonical(b[route])).map((route): PluginChange => {
    const careful = a[route]?.ask === true;
    return { path: `pages.${route}`, kind: !a[route] ? "add" : !b[route] ? "remove" : "change", careful, ...(careful ? { before: a[route], after: b[route] ?? null } : {}) };
  });
  return before && after ? found : [{ path: "", kind: before ? "remove" : "add", careful: false }, ...found];
}
