import type { Look } from "./drafts.ts";
import { ObantoError, fail } from "./errors.ts";
import { handleFiles } from "./files.ts";
import type { Backend } from "./http.ts";
import { lines } from "./lines.ts";
import { heard, type Voice, voice } from "./messages.ts";
import { call, linked } from "./ops.ts";
import { PAGES } from "./pages.ts";
import { page } from "./person.ts";
import { escape } from "./reply.ts";
import type { Actor, Data } from "./types.ts";
import { moment, type Row, type Slip, view } from "./view.ts";

/**
 * The workspace as it will be, for whoever has the link: prepared changes done, at the planned time, seen by a visitor.
 * A person gets every change side by side. A site or an app asks /preview/<token>/api/<operation> and shows its own pages with it.
 * Every request does the changes, answers, and takes them back. So lists, sums, search and forms are all as they will be,
 * and nothing that happens here stays.
 */
const PATH = /^\/preview\/([\w.-]+)(\/.*)?$/;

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
    if (look.set && !rest?.replace("/", "")) return changes((await workspace.stacks.reaching(() => workspace.drafts.comparison(look))) as unknown as Slip, look, speak, pages);
    const file = /^\/files\/(?:([\w-]+)|([a-z][a-z0-9_]*)\/([\w-]+)\/([A-Za-z]\w*))$/.exec(rest ?? "");
    if (file) {
      const info = workspace.drafts.inside(look, () => (file[1] ? workspace.shelf.get(visitor, file[1]) : workspace.shelf.at(visitor, file[2]!, file[3]!, file[4]!)));
      // Whether they may see it is decided. The content goes out the usual way, ranges included.
      const to = new URL(workspace.shelf.link(look.actor, info.id).path, url.origin);
      return await handleFiles(request, to, backend, visitor, read, json, true);
    }
    return note(speak.t("previewNothing"), 404);
  } catch (e) {
    // A script gets the error as every other call does. A person gets a page.
    if (!(e instanceof ObantoError) || api) throw e;
    const own = !e.say && e.code === "not_found" ? speak.t("previewNothing") : speak.t("previewFailed", { reason: heard(e, speak) });
    return note(own, e.status);
  }

  function note(text: string, status: number) {
    return page(speak.t("previewTitle"), `<h1>${escape(speak.t("previewTitle"))}</h1><p>${escape(text)}</p>`, { speak, pages, status });
  }
}

/** Every change of a set, side by side. */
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
