import type { Look } from "./drafts.ts";
import { BantoError, fail } from "./errors.ts";
import { handleFiles } from "./files.ts";
import type { Backend } from "./http.ts";
import { lines } from "./lines.ts";
import { heard, type Voice, voice } from "./messages.ts";
import { call, linked } from "./ops.ts";
import { PAGES } from "./pages.ts";
import { page } from "./person.ts";
import { active, apart } from "./plugin.ts";
import { escape } from "./reply.ts";
import type { Actor, Data } from "./types.ts";
import { moment, type Row, type Slip, view } from "./view.ts";

/**
 * The workspace as it will be, for whoever has the link: prepared changes done, at the planned time, seen by a visitor.
 * Every request does the changes, answers, and takes them back. So lists, sums, search and forms are all as they will be,
 * and nothing that happens here stays.
 */
const PATH = /^\/preview\/([\w.-]+)(\/.*)?$/;
const PRIVATE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };

export async function handlePreview(request: Request, url: URL, backend: Backend, visitor: Actor, read: () => Promise<unknown>, json: (body: unknown, status?: number) => Response): Promise<Response | null> {
  const [, token, rest] = PATH.exec(url.pathname) ?? [];
  if (!token) return null;
  const { workspace, pages = PAGES } = backend;
  const speak = voice(visitor.lang, pages.languages);
  const api = /^\/api\/([a-z][a-z0-9_]*)$/.exec(rest ?? "")?.[1];
  try {
    if (api) {
      if (request.method !== "POST") return fail("invalid", "Use POST here");
      const input = await read();
      const look = workspace.drafts.look(token);
      return json(await workspace.stacks.reaching(() => workspace.drafts.inside(look, () => linked(call(workspace, visitor, api, input) as Data, url.origin))));
    }
    if (request.method !== "GET" && request.method !== "HEAD") return fail("refused", speak.t("previewOnly"));
    const look = workspace.drafts.look(token);
    if (look.list) return changes((await workspace.stacks.reaching(() => workspace.drafts.comparison(look))) as unknown as Slip, look, speak, pages);
    const file = /^\/files\/(?:([\w-]+)|([a-z][a-z0-9_]*)\/([\w-]+)\/([A-Za-z]\w*))$/.exec(rest ?? "");
    if (file) {
      const info = workspace.drafts.inside(look, () => (file[1] ? workspace.shelf.get(visitor, file[1]) : workspace.shelf.at(visitor, file[2]!, file[3]!, file[4]!)));
      // Whether they may see it is decided. The content goes out the usual way, ranges included.
      const to = new URL(workspace.shelf.link(look.actor, info.id).path, url.origin);
      return await handleFiles(request, to, backend, visitor, read, json, true);
    }
    const answer = await visit(request, new URL(`${rest ?? "/"}${url.search}`, url.origin), backend, visitor, look);
    if (!answer) return note(speak.t("previewNothing"), 404);
    return apart(await inPreview(answer, `/preview/${token}`, url.origin, speak));
  } catch (e) {
    // A script gets the error as every other call does. A person gets a page.
    if (!(e instanceof BantoError) || api) throw e;
    const own = !e.say && e.code === "not_found" ? speak.t("previewNothing") : speak.t("previewFailed", { reason: heard(e, speak) });
    return note(own, e.status);
  }

  function note(text: string, status: number) {
    return page(speak.t("previewTitle"), `<h1>${escape(speak.t("previewTitle"))}</h1><p>${escape(text)}</p>`, { speak, pages, status });
  }
}

async function visit(request: Request, url: URL, { workspace }: Backend, visitor: Actor, look: Look): Promise<Response | null> {
  for (const { plugin, config } of active(workspace.plugins, workspace.blueprint)) {
    // What a plugin reads before it first waits is read in one go. Anything later does the changes again.
    let together = false;
    const within = <T>(ask: () => T) => (together ? ask() : workspace.drafts.inside(look, ask));
    const done = await workspace.stacks.reaching(() => {
      together = true;
      try {
        return workspace.drafts.inside(look, () => plugin.fetch?.({ config, blueprint: workspace.blueprint, visit: (op, input) => within(() => call(workspace, visitor, op, input) as Data), former: (...of) => within(() => workspace.former(visitor, ...of)) }, request, url));
      } finally {
        together = false;
      }
    });
    if (done) return done;
  }
  return null;
}

/** Keeps the person inside the preview: addresses of the workspace get the link in front, and a line says what this is. */
async function inPreview(answer: Response, base: string, origin: string, speak: Voice): Promise<Response> {
  const headers = new Headers(answer.headers);
  for (const [name, value] of Object.entries(PRIVATE)) headers.set(name, value);
  headers.delete("ETag");
  const to = headers.get("Location");
  if (to) headers.set("Location", to.startsWith(origin) ? base + to.slice(origin.length) : to.startsWith("/") && !to.startsWith("//") ? base + to : to);
  if (!(headers.get("Content-Type") ?? "").startsWith("text/html") || !answer.body) return new Response(answer.body, { status: answer.status, headers });
  const here = (path: string) => (path.startsWith(`${origin}/`) ? base + path.slice(origin.length) : /^\/(?![/\\])/.test(path) ? base + path : path);
  const html = (await answer.text())
    .replace(/(\s(?:href|src|action|poster|formaction)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_, name: string, a?: string, b?: string) => `${name}"${here(a ?? b ?? "").replace(/"/g, "&#34;")}"`)
    .replace(/(\ssrcset\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_, name: string, a?: string, b?: string) => `${name}"${(a ?? b ?? "").split(",").map((s) => here(s.trim())).join(", ").replace(/"/g, "&#34;")}"`)
    .replace(/url\((['"]?)(\/(?![/\\])[^'")]*)\1\)/g, (_, q: string, path: string) => `url(${q}${here(path)}${q})`);
  const bar = `<div role="note" style="position:fixed;z-index:2147483647;left:50%;bottom:12px;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 24px);padding:6px 14px;border-radius:99px;background:#1c3557;color:#fff;font:14px/1.5 system-ui,sans-serif;pointer-events:none;box-shadow:0 2px 12px rgba(0,0,0,.3)">${escape(speak.t("previewBar"))}</div>`;
  const end = html.toLowerCase().lastIndexOf("</body");
  headers.delete("Content-Length");
  return new Response(end < 0 ? html + bar : html.slice(0, end) + bar + html.slice(end), { status: answer.status, headers });
}

/** Every change of a set, side by side, when there is no page to look at or the person wants to compare. */
function changes(slip: Slip & { name?: string | null; releaseAt?: string | null }, _: Look, speak: Voice, pages: NonNullable<Backend["pages"]>): Response {
  const { t } = speak;
  const line = (r: Row) => {
    const long = (r.before?.length ?? 0) + (r.after?.length ?? 0) > 120 || /\n/.test(`${r.before ?? ""}${r.after ?? ""}`);
    const body = r.before !== null && r.after !== null && long
      ? lines(r.before, r.after).map((l) => (l.kind === "-" ? `<del>${escape(l.text) || "&nbsp;"}</del>` : l.kind === "+" ? `<ins>${escape(l.text) || "&nbsp;"}</ins>` : `<span>${escape(l.text) || "&nbsp;"}</span>`)).join("")
      : `${r.before === null ? "" : `<del>${escape(r.before)}</del> `}${r.after === null ? "" : `<ins>${escape(r.after)}</ins>`}`;
    return long ? `<dt class="wide">${escape(r.label)}</dt><dd class="wide">${body}</dd>` : `<dt>${escape(r.label)}</dt><dd>${body}</dd>`;
  };
  const { sections, stamps } = view(slip, speak);
  return page(slip.name ?? t("previewTitle"),
    `<p class="workspace">${escape(slip.workspace.name)}</p><h1>${escape(slip.name ?? t("previewTitle"))}</h1><p class="sub">${escape(slip.releaseAt ? t("previewPlanned", { time: moment(slip.releaseAt, slip.workspace.timezone, speak) }) : t("previewNotYet"))}</p>` +
    sections.map((s) => `<section>${s.title ? `<h2>${escape(s.title)}</h2>` : ""}<dl>${s.rows.map(line).join("")}</dl></section>`).join("") +
    (stamps.length ? `<p class="stamps">${escape(t("stamps", { fields: stamps.map((r) => r.label).join(t("comma")) }))}</p>` : ""),
    { speak, pages });
}
