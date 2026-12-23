import { canonical, normalizePermission } from "../../blueprint.ts";
import { BantoError } from "../../errors.ts";
import { actorVar, compile, scope } from "../../expr.ts";
import { CORE_PATH, type PluginChange } from "../../plugin.ts";
import { Params } from "../../sql.ts";
import { type Blueprint, isSystemField } from "../../types.ts";
import { attr, expands, holes, lists, type Node, parseHtml, QUOTED, STYLES, template, walk as elements } from "./template.ts";

/** サイトの 1 ページ。鍵のない訪問者に見えるものだけで描く。 */
export interface Page {
  title?: string;
  description?: string;
  /** 共有されたときの画像。 */
  image?: string;
  html?: string;
  /** "/news/{id}" のような場所で、1 件を選ぶコレクション。 */
  of?: string;
  noindex?: boolean;
  /** 変えるときに、人に確かめる。 */
  ask?: true;
  /** HTML の代わりに、このコレクションの RSS を出す。以下は、その項目の名前。 */
  feed?: string;
  item?: string;
  body?: string;
  date?: string;
  link?: string;
}
/** この部品の設定。 */
export interface Site {
  pages?: Record<string, Page>;
}
type Bad = (at: string, message: string) => void;

const TEXTS = ["title", "description", "image", "html", "of", "feed", "item", "body", "date", "link"];
const FLAGS = ["noindex", "ask"];

export function check(site: Site, bp: Blueprint, bad: Bad) {
  for (const key of Object.keys(site)) if (key !== "pages") bad(key, "この設定はありません（使えるもの: pages）");
  const pages = site.pages ?? {};
  if (typeof pages !== "object" || Array.isArray(pages)) return bad("pages", "オブジェクトが必要です");
  const has = (collection: string, field: string) => !!bp.collections[collection]?.fields[field] || isSystemField(field);
  for (const [route, page] of Object.entries(pages)) {
    const at = `pages.${route}`;
    if (route !== "*" && !/^\/(?:[^\s/?#{}"<>%\\]+|\{[A-Za-z]\w*\})?(?:\/(?:[^\s/?#{}"<>%\\]+|\{[A-Za-z]\w*\}))*$/.test(route)) {
      bad(at, 'ページの場所は "/news" や "/news/{id}" のように書きます。全体の枠は "*" です');
      continue;
    }
    if (CORE_PATH.test(route) || /^\/(banto\.js|robots\.txt|sitemap\.xml)$/.test(route)) bad(at, "店のほかの入口が使っている場所です");
    if (!page || typeof page !== "object" || Array.isArray(page)) {
      bad(at, "オブジェクトが必要です");
      continue;
    }
    const wrong = Object.entries(page).filter(([key, value]) => {
      const want = TEXTS.includes(key) ? "string" : FLAGS.includes(key) ? "boolean" : null;
      if (want === null) bad(`${at}.${key}`, `この設定はありません（使えるもの: ${[...TEXTS, ...FLAGS].join(", ")}）`);
      else if (typeof value !== want) bad(`${at}.${key}`, `${want} が必要です`);
      return typeof value !== want;
    });
    if (wrong.length) continue;
    const params = [...route.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    if (page.feed !== undefined) {
      if (!bp.collections[page.feed]) bad(`${at}.feed`, `コレクション「${page.feed}」はありません`);
      else for (const key of ["item", "body", "date"] as const) {
        const field = page[key] ?? (key === "item" ? "title" : undefined);
        if (field && !has(page.feed, field)) bad(`${at}.${key}`, `${page.feed} に ${field} という項目はありません`);
      }
      if (page.link && !Object.entries(pages).some(([r, p]) => r === page.link && p.of === page.feed)) bad(`${at}.link`, `「${page.link}」という、${page.feed} の 1 件のページがありません`);
      if (page.html !== undefined || page.of !== undefined || params.length) bad(at, "feed のページに html や of は書けません");
      continue;
    }
    if (page.html === undefined) bad(`${at}.html`, "必須です");
    if ((page.html?.length ?? 0) > 200_000) bad(`${at}.html`, "20 万文字までです");
    if (route === "*") {
      if (!page.html?.includes("{content}")) bad(`${at}.html`, "各ページの中身が入る場所に {content} が必要です");
      if (page.of) bad(`${at}.of`, "全体の枠には書けません");
    }
    if (params.length > 1 || (params.length === 1) !== (page.of !== undefined)) bad(at, 'of は、"/news/{id}" のように { } を 1 つだけ含む場所で使います');
    if (page.of !== undefined && !bp.collections[page.of]) {
      bad(`${at}.of`, `コレクション「${page.of}」はありません`);
      continue;
    }
    if (page.of && params[0] && !has(page.of, params[0])) bad(at, `${page.of} に ${params[0]} という項目はありません`);
    for (const key of ["title", "description", "image"] as const)
      if (page[key]) blanks(bp, `${at}.${key}`, [{ t: "text", s: page[key] }], page.of ?? null, bad);
    if (page.html) blanks(bp, `${at}.html`, parseHtml(route === "*" ? page.html.replace("{content}", "") : page.html), page.of ?? null, bad);
  }
}

/** テンプレートの { } と一覧の指定が、ある項目だけを指しているか。 */
function blanks(bp: Blueprint, at: string, nodes: Node[], collection: string | null, bad: Bad) {
  if (collection) {
    const fields = bp.collections[collection]!.fields;
    for (const { path, style } of holes(nodes)) {
      const [name, next, ...more] = path.split(".") as [string, ...string[]];
      const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
      if (!field && !isSystemField(name)) bad(at, `{${path}}: ${collection} に ${name} という項目はありません`);
      else if (next !== undefined && (field?.type !== "ref" || field.multiple || more.length || !(bp.collections[field.to]?.fields[next] || isSystemField(next))))
        bad(at, `{${path}}: 参照の先の項目を 1 つだけたどれます（例: session.title）`);
      if (style && !STYLES.includes(style)) bad(at, `{${path}|${style}}: 使える形は ${STYLES.join(", ")} です`);
    }
  }
  elements(nodes, (e) => {
    if (!lists(e)) return e.name !== "template";
    const from = attr(e, "data-banto")!;
    const inner = template(e);
    if (!bp.collections[from]) return void bad(at, `data-banto="${from}": このコレクションはありません`), false;
    if (!inner) return void bad(at, `data-banto="${from}": 中に <template> が必要です`), false;
    const where = attr(e, "data-where")?.replace(QUOTED, "null");
    for (const source of [where, ...(attr(e, "data-sort")?.split(",").map((s) => s.trim().replace(/^-/, "")) ?? [])])
      if (source)
        try {
          compile(source, scope({ blueprint: bp, params: new Params(), now: new Date(0), vars: { actor: actorVar({ id: "x", name: "x", role: "public", kind: "public" }) }, row: { collection: from, alias: "r" } }));
        } catch (error) {
          if (!(error instanceof BantoError)) throw error;
          bad(at, `data-banto="${from}": ${error.message}`);
        }
    for (const name of new Set([...(attr(e, "data-expand")?.split(",").map((s) => s.trim()) ?? []), ...expands(inner.children)]))
      if (bp.collections[from]!.fields[name]?.type !== "ref") bad(at, `data-banto="${from}": ${name} は参照の項目ではありません`);
    blanks(bp, at, inner.children, from, bad);
    return false;
  });
}

/** 間違いではないが、書いた人の思いどおりには見えないもの。訪問者に見せていないデータを、ページが使っているとき。 */
export function notes(site: Site, bp: Blueprint): string[] {
  const found = new Set<string>();
  const read = (collection: string) => {
    const can = bp.roles?.public?.can?.[collection] ?? bp.roles?.public?.can?.["*"];
    const grant = typeof can === "object" ? normalizePermission(can.read) : can ? {} : null;
    return grant ? { fields: grant.fields } : null;
  };
  const look = (route: string, collection: string, nodes: Node[]) => {
    const seen = read(collection);
    if (!seen) return void found.add(`${route}: 訪問者（public）は ${collection} を読めないので、何も出ません`);
    for (const { path } of holes(nodes)) {
      const name = path.split(".")[0]!;
      if (seen.fields && name !== "id" && !seen.fields.includes(name)) found.add(`${route}: 訪問者（public）は ${collection}.${name} を読めないので、空になります`);
    }
  };
  for (const [route, page] of Object.entries(site.pages ?? {})) {
    if (page.feed) {
      look(route, page.feed, [{ t: "text", s: [page.item ?? "title", page.body, page.date].filter(Boolean).map((f) => `{${f}}`).join("") }]);
      continue;
    }
    const nodes = parseHtml(page.html ?? "");
    if (page.of) look(route, page.of, [...nodes, { t: "text", s: [page.title, page.description, page.image].join(" ") }]);
    const nested = (list: Node[]) => elements(list, (e) => {
      if (!lists(e)) return;
      const inner = template(e)!;
      look(route, attr(e, "data-banto")!, inner.children);
      nested(inner.children);
      return false;
    });
    nested(nodes);
  }
  return [...found];
}

/** ページは前の版に戻せるので、尋ねない。店の人が ask を付けたページだけは、変える前に確かめる。 */
export function changes(before: Site | null, after: Site | null): PluginChange[] {
  const [a, b] = [before?.pages ?? {}, after?.pages ?? {}];
  const found = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((route) => canonical(a[route]) !== canonical(b[route])).map((route): PluginChange => {
    const careful = a[route]?.ask === true;
    return { path: `pages.${route}`, kind: !a[route] ? "add" : !b[route] ? "remove" : "change", careful, ...(careful ? { before: a[route], after: b[route] ?? null } : {}) };
  });
  return before && after ? found : [{ path: "", kind: before ? "remove" : "add", careful: false }, ...found];
}
