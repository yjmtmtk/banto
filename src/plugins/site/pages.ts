import { BantoError, fail } from "../../errors.ts";
import { sha256 } from "../../ids.ts";
import type { Host } from "../../plugin.ts";
import { escape } from "../../reply.ts";
import { plain } from "../../reuse.ts";
import type { Data } from "../../types.ts";
import { EMBED } from "./assets.gen.ts";
import type { Page, Site } from "./check.ts";
import { absolute, attr, type Context, excerpt, expands, fill, type Labels, lists, moreOf, type Node, parseHtml, render, show, walk } from "./template.ts";

/**
 * Serves the pages in the blueprint as a website.
 * Data is always read as a visitor without a key, so what public cannot see never appears here.
 */

/** Lists on one page. Lists inside lists must not multiply queries without end. */
const LISTS_MAX = 60;
/** What repeats may add this many characters to a page. */
const ROOM = 5_000_000;
/** How long the HTML of a page made elsewhere may be. */
const DRAW_MAX = 2_000_000;
const SITEMAP_MAX = 5000;
const STYLE = `<style>body{margin:0 auto;padding:32px 20px 64px;max-width:44rem;font:17px/1.9 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;color:#1d2226;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto;border-radius:6px}h1,h2,h3{line-height:1.45}a{color:#1c4f8a}time{color:#5d6770;font-size:.9em}input,textarea,select,button{font:inherit;padding:.5em .7em;max-width:100%}@media(prefers-color-scheme:dark){body{background:#14181c;color:#e6e8e5}a{color:#8fbcf0}time{color:#9ba4ad}}</style>`;

const trees = new Map<string, Node[]>();
function tree(source: string) {
  let known = trees.get(source);
  if (!known) {
    if (trees.size > 200) trees.clear();
    trees.set(source, (known = parseHtml(source)));
  }
  return known;
}

/** What visitors may not see is not there for them, and they do not hear why. But a workspace that is busy has not said that nothing is there. */
function quietly<T>(fn: () => T, otherwise: T): T {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof BantoError) || e.code === "too_many") throw e;
    return otherwise;
  }
}

/** path is as it stands in the address, since a value in it may hold a slash of its own. */
function match(pages: Record<string, Page>, path: string): { route: string; page: Page; param?: { field: string; value: string } } | null {
  const parts = path.split("/").map(decodeURIComponent);
  const whole = parts.join("/");
  if (whole !== "/404" && Object.hasOwn(pages, whole)) return { route: whole, page: pages[whole]! };
  for (const [route, page] of Object.entries(pages)) {
    if (!page.of) continue;
    const want = route.split("/");
    if (want.length !== parts.length) continue;
    const at = want.findIndex((s) => s.startsWith("{"));
    if (parts[at] && want.every((s, i) => i === at || s === parts[i])) return { route, page, param: { field: want[at]!.slice(1, -1), value: parts[at]! } };
  }
  return null;
}

const address = (route: string, record: Data) =>
  route.split("/").map((s) => (s.startsWith("{") ? encodeURIComponent(String(record[s.slice(1, -1)] ?? "")) : encodeURI(s))).join("/");

/** Where visitors find one record. */
export function pageOf(workspace: Host<Site>, collection: string, id: string): string | null | undefined {
  const route = Object.entries(workspace.config.pages ?? {}).find(([, p]) => p.of === collection)?.[0];
  if (!route) return undefined;
  return quietly(() => address(route, (workspace.visit("get", { collection, id }) as { record: Data }).record), null);
}

const send = (body: string, type: string, request: Request, status = 200, more: Record<string, string> = {}) => {
  const etag = `"${sha256(body).slice(0, 24)}"`;
  const headers = { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "public, max-age=60", ETag: etag, "Access-Control-Allow-Origin": "*", "Referrer-Policy": "strict-origin-when-cross-origin", ...more };
  if (status === 200 && request.headers.get("If-None-Match")?.includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : body, { status, headers });
};

export function handlePages(workspace: Host<Site>, request: Request, url: URL): Response | null | Promise<Response> {
  try {
    return answer(workspace, request, url);
  } catch (e) {
    if (!(e instanceof BantoError) || e.code !== "too_many") throw e;
    const ja = languageOf(Object.values(workspace.config.pages ?? {}).map((p) => p.html).join("")) === "ja";
    const busy: Page = ja ? { title: "混み合っています", html: "<h1>混み合っています</h1><p>1 分ほど待ってから、開き直してください。</p>" }
      : { title: "Busy", html: "<h1>Many people are here right now</h1><p>Please open this page again in a minute.</p>" };
    return send(draw(workspace, workspace.config.pages ?? {}, "/404", { ...busy, noindex: true }, null, url, () => {}), "text/html", request, 503, LATER);
  }
}
/** What is not complete is not kept, and search engines come back later. */
const LATER = { "Cache-Control": "no-store", "Retry-After": "60" };

function answer(workspace: Host<Site>, request: Request, url: URL): Response | null | Promise<Response> {
  const pages = workspace.config.pages ?? {};
  const drawn = request.method === "POST" ? /^\/draw(?:\/(\w+)\/(\w+)\/([^/]+))?$/.exec(url.pathname) : null;
  if (drawn) return drawElsewhere(workspace, request, url, drawn);
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (url.pathname === "/banto.js")
    return new Response(EMBED, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } });
  if (!Object.keys(pages).length) return null;
  const path = url.pathname;
  try {
    decodeURIComponent(path);
  } catch {
    return null;
  }
  const zone = workspace.blueprint.timezone ?? "UTC";
  if (path === "/robots.txt")
    return send(`User-agent: *\nDisallow: /ask/\nDisallow: /join\nDisallow: /notify\nDisallow: /oauth/\nDisallow: /api/\nDisallow: /preview/\n\nSitemap: ${url.origin}/sitemap.xml\n`, "text/plain", request);
  if (path === "/sitemap.xml") return send(sitemap(workspace, pages, url.origin), "application/xml", request);

  const found = match(pages, path);
  if (!found && path.length > 1 && path.endsWith("/") && match(pages, path.replace(/\/+$/, "")))
    return elsewhere(path.replace(/\/+$/, "").replace(/^\/+/, "/"), url);
  if (found?.page.feed) return send(feed(workspace, found.page, url.origin, found.route, zone), "application/rss+xml", request);

  const about = found?.param
    ? one(workspace, found.page.of!, found.param, tree([found.page.html, pages["*"]?.html, found.page.title, found.page.description, found.page.image].filter(Boolean).join("\n")))
    : null;
  if (found && (about || !found.param)) {
    let late = false;
    const html = draw(workspace, pages, found.route, found.page, about, url, (e) => void (late ||= e.code === "too_many"));
    return late ? send(html, "text/html", request, 503, LATER) : send(html, "text/html", request);
  }
  const now = found?.param && moved(workspace, found.page.of!, found.param);
  if (now) return elsewhere(address(found!.route, now), url);
  const lost: Page = pages["/404"] ?? (languageOf(Object.values(pages).map((p) => p.html).join("")) === "ja"
    ? { title: "見つかりません", html: "<h1>見つかりません</h1><p>このページは、ないか、なくなりました。</p>" }
    : { title: "Not found", html: "<h1>Not found</h1><p>This page does not exist, or it is gone.</p>" });
  return send(draw(workspace, pages, "/404", { ...lost, noindex: true }, null, url, () => {}), "text/html", request, 404, { "Cache-Control": "no-store" });
}

/** The address may lead somewhere else again one day, so browsers do not keep this for good. */
const elsewhere = (path: string, url: URL) => new Response(null, { status: 301, headers: { Location: path + url.search, "Cache-Control": "public, max-age=60" } });

/** The record that was found under this value before, as it is now. */
function moved(workspace: Host<Site>, collection: string, { field, value }: { field: string; value: string }): Data | null {
  const id = workspace.former(collection, field, value);
  return id === null ? null : quietly(() => (workspace.visit("get", { collection, id }) as { record: Data }).record, null);
}

/** The language of a page that does not say so with <html lang>. */
const languageOf = (text: string) => (/[\u3041-\u30ff]/.test(text) ? "ja" : "en");

/** A record a page is about, with what goes in as HTML and the words for its options. */
interface About {
  record: Data;
  html: string[];
  labels: Labels;
}
/** The references among the names before a dot. Rows of a list come along anyway. */
const references = (workspace: Host<Site>, collection: string, names: string[]) =>
  names.filter((name) => workspace.blueprint.collections[collection]?.fields[name]?.type === "ref");

function one(workspace: Host<Site>, collection: string, { field, value }: { field: string; value: string }, nodes: Node[]): About | null {
  const input = { collection, html: true, expand: references(workspace, collection, expands(nodes)) };
  return quietly(() => {
    if (field === "id") return workspace.visit("get", { ...input, id: value }) as unknown as About;
    const text = `'${value.replace(/[\\']/g, "\\$&")}'`;
    // An address is text. In a field that is a number, or may compute one, 12 is meant as the number too.
    const number = ["number", "formula", "rollup"].includes(workspace.blueprint.collections[collection]?.fields[field]?.type ?? "") && String(Number(value)) === value && Number.isFinite(Number(value));
    const { records, html, labels } = workspace.visit("find", { ...input, where: number ? `${field} in [${text}, ${value}]` : `${field} == ${text}`, limit: 1 }) as unknown as { records: Data[] } & Omit<About, "record">;
    return records[0] ? { record: records[0], html, labels } : null;
  }, null);
}

const languageIn = (source: string, otherwise = "") => /<html[^>]*\slang=["']?([\w-]+)/i.exec(source)?.[1] ?? languageOf(source + otherwise);

/**
 * What the marks in a template need to be drawn. refused hears of a list that got no answer, and decides whether the page goes out without it.
 */
function context(workspace: Host<Site>, about: About | null, url: URL, lang: string, refused: (e: BantoError, collection: string) => void, base = ""): Context {
  let left = LISTS_MAX;
  return {
    record: about?.record ?? null, safe: about?.html ?? [], labels: about?.labels ?? {},
    zone: workspace.blueprint.timezone ?? "UTC", lang, base, room: { left: ROOM },
    query: (name) => url.searchParams.get(name) ?? "",
    turns: {
      count: 0,
      link(name, next) {
        const { searchParams } = plain(url);
        searchParams.set(name, next);
        return `?${searchParams}`;
      },
    },
    list(collection, { id, where, sort, limit, expand, after }) {
      const input = { collection, html: true, expand: references(workspace, collection, expand) };
      try {
        if (left-- <= 0) fail("too_large", `One page can have at most ${LISTS_MAX} lists, those inside lists included`);
        if (id !== undefined) {
          const { record, html, labels } = workspace.visit("get", { ...input, id }) as unknown as About;
          return { records: [record], html, labels };
        }
        const find = (from: Data) => workspace.visit("find", { ...input, limit: limit ?? 50, ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...from }) as unknown as { records: Data[]; html: string[]; labels: Labels; next: string | null };
        if (!after) return find({});
        try {
          return find({ cursor: after });
        } catch (e) {
          // The list may have got another order since the link was made. Then it begins again.
          if (!(e instanceof BantoError) || e.code !== "invalid") throw e;
          return find({});
        }
      } catch (e) {
        if (!(e instanceof BantoError)) throw e;
        const none = { records: [], html: [], labels: {} };
        if (id !== undefined && e.code === "not_found") return none;
        refused(e, collection);
        // What visitors may not see is not there for them. Too much is another matter.
        return e.code === "too_many" || e.code === "too_large" ? null : none;
      }
    },
  };
}

/**
 * Puts the data into a page made elsewhere, for a site with a server of its own: it sends its HTML with the usual marks and gets it back drawn.
 * POST /draw is for a page with lists, POST /draw/news/slug/opening for a page about one record.
 */
async function drawElsewhere(workspace: Host<Site>, request: Request, url: URL, [, collection, field, value]: RegExpExecArray): Promise<Response> {
  if (Number(request.headers.get("Content-Length")) > DRAW_MAX) return fail("too_large", `The HTML can have at most ${DRAW_MAX.toLocaleString("en")} bytes`);
  const source = await request.text();
  if (source.length > DRAW_MAX) return fail("too_large", `The HTML can have at most ${DRAW_MAX.toLocaleString("en")} bytes`);
  const nodes = parseHtml(source);
  let about: About | null = null;
  if (collection && field) {
    let wanted: string;
    try {
      wanted = decodeURIComponent(value!);
    } catch {
      return fail("invalid", "The address is not written correctly");
    }
    about = one(workspace, collection, { field, value: wanted }, nodes);
    if (!about) {
      const now = moved(workspace, collection, { field, value: wanted });
      const lost = new BantoError("not_found", "Visitors see no such record", now ? `Its ${field} is now ${String(now[field])}. Send visitors there with a 301.` : undefined);
      return Response.json(lost.toJSON(), { status: 404, headers: { "Cache-Control": "no-store", ...(now ? { "Banto-Moved": encodeURIComponent(String(now[field])) } : {}) } });
    }
  }
  return new Response(render(nodes, context(workspace, about, url, languageIn(source), (e, from) => {
    // A 404 is for the record the page is about.
    throw ["too_many", "too_large"].includes(e.code) ? e : new BantoError("invalid", `data-banto="${from}": ${e.message}`);
  }, url.origin)), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function draw(workspace: Host<Site>, pages: Record<string, Page>, route: string, page: Page, about: About | null, url: URL, late: (e: BantoError) => void): string {
  const layout = pages["*"]?.html;
  const source = layout ? layout.replace("{content}", () => page.html ?? "") : (page.html ?? "");
  const nodes = tree(source);
  const lang = languageIn(source, workspace.blueprint.name);
  const record = about?.record ?? null;
  const c = context(workspace, about, url, lang, late);
  const name = workspace.blueprint.name;
  const put = (text: string | undefined) => (text ? fill(text, c) : "").trim();
  const title = put(page.title) || name;
  const description = excerpt(put(page.description), 160);
  const image = put(page.image);
  const address_ = url.origin + (record ? address(route, record) : encodeURI(route));
  const feeds = Object.entries(pages).filter(([, p]) => p.feed);
  const meta = (key: string, value: string) => (value ? `<meta ${key.startsWith("og:") ? "property" : "name"}="${key}" content="${escape(value)}">` : "");
  const head = [
    /<title[\s>]/i.test(source) ? "" : `<title>${escape(title === name || title.includes(name) ? title : `${title}｜${name}`)}</title>`,
    /<meta[^>]+viewport/i.test(source) ? "" : '<meta name="viewport" content="width=device-width,initial-scale=1">',
    meta("description", description),
    page.noindex ? meta("robots", "noindex") : `<link rel="canonical" href="${escape(address_)}">`,
    meta("og:title", title), meta("og:description", description), meta("og:type", record ? "article" : "website"), meta("og:url", address_), meta("og:site_name", name),
    image ? meta("og:image", new URL(image, url.origin).href) + meta("twitter:card", "summary_large_image") : "",
    ...feeds.map(([at, p]) => `<link rel="alternate" type="application/rss+xml" title="${escape(p.title ?? name)}" href="${escape(encodeURI(at))}">`),
    /<style|rel=["']?stylesheet/i.test(source) ? "" : STYLE,
  ].filter(Boolean).join("\n");
  let form = false;
  walk(nodes, (e) => void (form ||= e.name === "form" && (attr(e, "data-banto-run") ?? attr(e, "data-banto-create")) !== undefined || (lists(e) && !!moreOf(e))));
  const script = form && !/banto\.js/.test(source) ? '<script src="/banto.js" defer></script>' : "";
  const body = render(nodes, c);
  if (!/<html[\s>]/i.test(source)) return `<!doctype html>\n<html lang="${lang}">\n<head>\n<meta charset="utf-8">\n${head}\n</head>\n<body>\n${body}\n${script}</body>\n</html>\n`;
  // Only the author's own tags are matched. A "</head>" inside a value has been escaped.
  const withHead = /<\/head\s*>/i.test(body) ? body.replace(/<\/head\s*>/i, () => `${head}\n</head>`) : body.replace(/<html[^>]*>/i, (all) => `${all}\n<head>\n<meta charset="utf-8">\n${head}\n</head>`);
  if (!script) return withHead;
  const end = withHead.toLowerCase().lastIndexOf("</body");
  return end < 0 ? withHead + script : withHead.slice(0, end) + script + withHead.slice(end);
}

function sitemap(workspace: Host<Site>, pages: Record<string, Page>, origin: string) {
  const urls: string[] = [];
  const add = (path: string, record?: Data) =>
    urls.push(`<url><loc>${escape(origin + path)}</loc>${typeof record?.updatedAt === "string" ? `<lastmod>${record.updatedAt}</lastmod>` : ""}</url>`);
  for (const [route, page] of Object.entries(pages)) {
    if (route === "*" || route === "/404" || page.feed || page.noindex) continue;
    if (!page.of) add(encodeURI(route));
    else
      quietly(() => {
        for (let cursor: string | null | undefined; cursor !== null && urls.length < SITEMAP_MAX; ) {
          const got = workspace.visit("find", { collection: page.of, limit: 500, ...(cursor ? { cursor } : {}) }) as { records: Data[]; next: string | null };
          got.records.forEach((r) => add(address(route, r), r));
          cursor = got.next;
        }
      }, undefined);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

function feed(workspace: Host<Site>, page: Page, origin: string, route: string, zone: string) {
  const { feed: collection, link, body, date = "createdAt", title } = page;
  const name = workspace.blueprint.name;
  const field = page.item ?? "title";
  const got = quietly(() => workspace.visit("find", { collection, html: true, limit: 30, sort: `-${date}` }) as { records: Data[]; html: string[] }, { records: [], html: [] });
  const clean = (text: string) => escape(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""));
  const items = got.records.map((r) => {
    const at = r[date];
    const to = link ? origin + address(link, r) : "";
    const text = body ? r[body] : undefined;
    const html = body && got.html.includes(body) ? absolute(String(text ?? ""), origin) : "";
    return [
      "<item>", `<title>${clean(show(r[field], undefined, { zone, lang: "ja", labels: {}, base: origin }))}</title>`,
      to ? `<link>${escape(to)}</link>` : "", `<guid isPermaLink="${to ? "true" : "false"}">${escape(to || String(r.id))}</guid>`,
      typeof at === "string" ? `<pubDate>${new Date(at).toUTCString()}</pubDate>` : "",
      text ? `<description>${clean(excerpt(text, 200))}</description>` : "", html ? `<content:encoded>${clean(html)}</content:encoded>` : "", "</item>",
    ].join("");
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>${clean(title ?? name)}</title><link>${escape(origin)}/</link><description>${clean(page.description ?? workspace.blueprint.description ?? name)}</description><atom:link href="${escape(origin + encodeURI(route))}" rel="self" type="application/rss+xml"/>
${items.join("\n")}\n</channel></rss>\n`;
}
