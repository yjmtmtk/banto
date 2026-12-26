import { fail } from "./errors.ts";
import type { Backend } from "./http.ts";
import { newId } from "./ids.ts";
import { assertExport, csvStream } from "./imports.ts";
import type { Blobs, Content } from "./store.ts";
import type { Actor, Data } from "./types.ts";
import type { Workspace } from "./workspace.ts";

const MB = 1024 * 1024;
/** A request to Cloudflare carries at most 100 MB, so larger files come in parts. */
const REQUEST_MAX = 90 * MB;
/** Files up to this size need no parts. */
export const PART = 16 * MB;
/** Stores take up to 10,000 parts of one file, so parts grow with the file. */
export const partSize = (size: number) => Math.max(PART, Math.ceil(size / 9000 / MB) * MB);
/** Types a browser may open in place. HTML and SVG would run with the rights of the workspace's pages. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|audio\/|video\/|text\/plain)/;

interface NewFile {
  id: string;
  name: string;
  type: string;
  size: number;
}
const fileOf = (name: unknown, type: unknown, size: number, id = newId("file")): NewFile => ({
  id, size,
  name: String(name ?? "").replace(/[\u0000-\u001f\\/]/g, "_").slice(0, 200) || "file",
  type: /^[\w.+-]+\/[\w.+-]+$/.test(String(type)) ? String(type).toLowerCase() : "application/octet-stream",
});

const need = (blobs: Blobs | null): Blobs => blobs ?? fail("refused", "This workspace has nowhere to keep files");

/** Permissions and limits come first. Nothing of the content is read only to be refused. */
export async function keep(workspace: Workspace, blobs: Blobs | null, actor: Actor, name: unknown, type: unknown, body: Content, size: number) {
  const place = need(blobs);
  workspace.shelf.assertUpload(actor, size);
  const file = fileOf(name, type, size);
  // On record before the content, so that content nobody finished sending is found and cleared.
  workspace.shelf.beginUpload(actor, { ...file, partSize: size, token: "", store: place.name, kind: "new", mark: "" });
  await place.put(file.id, body, file.type, size);
  return workspace.shelf.finishUpload(actor, file.id);
}

/** The length the sender declared. The store checks that it is true. */
function lengthOf(request: Request): number {
  const text = request.headers.get("Content-Length");
  if (!text || !/^\d+$/.test(text)) return fail("invalid", "Content-Length is needed");
  return Number(text);
}

type Send = (body: unknown, status?: number, headers?: Record<string, string>) => Response;

/** Everything about file contents: sending one at once or in parts, and reading it. null when the path is about something else. */
export async function handleFiles(request: Request, url: URL, { workspace, blobs, others = [] }: Backend, actor: Actor, read: () => Promise<unknown>, json: Send, open: boolean): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method;
  const none = new Uint8Array();

  if (path === "/api/files" && method === "POST") {
    const size = lengthOf(request);
    if (size > REQUEST_MAX) return fail("too_large", `One request carries at most ${REQUEST_MAX / MB} MB`, "Send larger files in parts: POST /api/uploads with name, type and size. obanto upload does it for you.");
    return json(await keep(workspace, blobs, actor, url.searchParams.get("name"), request.headers.get("Content-Type"), request.body ?? none, size));
  }

  // Receiving files in a move: only for files on record whose content is missing.
  const arriving = method === "PUT" ? /^\/api\/files\/([\w-]+)$/.exec(path)?.[1] : undefined;
  if (arriving) {
    const { missing, ...info } = workspace.awaits(actor, arriving, lengthOf(request));
    if (missing) {
      await need(blobs).put(info.id, request.body ?? none, info.type, info.size);
      workspace.shelf.placed(info.id, need(blobs).name);
    } else await request.body?.cancel();
    return json({ file: info, stored: missing });
  }

  if (path === "/api/uploads" && method === "POST") {
    const input = (await read()) as Data;
    const place = need(blobs);
    let file: NewFile;
    if (typeof input.restore === "string") {
      const { missing, ...info } = workspace.awaits(actor, input.restore);
      if (!missing) return json({ file: info, stored: false });
      const known = workspace.shelf.upload(actor, input.restore);
      if (known) return json(progress(known));
      file = info;
    } else {
      const size = Number(input.size);
      if (typeof input.name !== "string" || !Number.isSafeInteger(size) || size < 1) return fail("invalid", "Send name, type and size in bytes");
      file = fileOf(input.name, input.type, size);
      // Asking again for the same file goes on where it stopped.
      const known = workspace.shelf.upload(actor, { file, mark: String(input.mark ?? "") });
      if (known) return json(progress(known));
      workspace.shelf.assertUpload(actor, size);
    }
    if (Math.ceil(file.size / partSize(file.size)) > 10_000 || partSize(file.size) > REQUEST_MAX) return fail("too_large", "This file is larger than the stores can take");
    const token = await place.begin(file.id, file.type);
    workspace.shelf.beginUpload(actor, { ...file, partSize: partSize(file.size), token, store: place.name, kind: input.restore ? "restore" : "new", mark: String(input.mark ?? "") });
    return json(progress(workspace.shelf.upload(actor, file.id)!));
  }

  const [, id, n] = /^\/api\/uploads\/([\w-]+)(?:\/(\d{1,5}))?$/.exec(path) ?? [];
  if (id) {
    const upload = workspace.shelf.upload(actor, id);
    if (!upload) {
      // The answer to the last request may have been lost on the way.
      if (method === "POST" && !n && workspace.shelf.owns(actor, id)) return json({ file: workspace.shelf.get(actor, id) });
      return fail("not_found", "There is no such upload, or it has ended", "Start again with POST /api/uploads.");
    }
    const place = [blobs, ...others].find((b) => b?.name === upload.store) ?? fail("refused", "The place this upload went to is no longer set up");
    const count = Math.ceil(upload.size / upload.partSize);
    if (n && method === "PUT") {
      const at = Number(n);
      const from = (at - 1) * upload.partSize;
      const size = Math.min(upload.partSize, upload.size - from);
      if (at < 1 || at > count) return fail("invalid", `This file has parts 1 to ${count}`);
      if (lengthOf(request) !== size) return fail("invalid", `Part ${at} must be ${size} bytes`);
      workspace.shelf.addPart(id, at, await place.part(id, upload.token, at, request.body ?? none, size, from));
      return json({ part: at });
    }
    if (n) return null;
    if (method === "GET") return json(progress(upload));
    if (method === "DELETE") {
      await place.abort(id, upload.token);
      workspace.shelf.endUpload(id);
      return json({ stopped: id });
    }
    if (method === "POST") {
      const missing = Array.from({ length: count }, (_, i) => i + 1).filter((i) => !upload.parts.has(i));
      if (missing.length) return fail("conflict", `${missing.length} of ${count} parts have not arrived`, "Send them and try again.", { missing: missing.slice(0, 100) });
      await place.finish(id, upload.token, Array.from({ length: count }, (_, i) => upload.parts.get(i + 1)!));
      return json(workspace.shelf.finishUpload(actor, id));
    }
    return null;
  }

  if (method !== "GET" && method !== "HEAD") return null;
  const csv = /^\/files\/csv\/([\w-]+\.[\w-]+)\/([^/]+)$/.exec(path);
  if (csv) {
    const { actor: as, query, reason } = workspace.exported(csv[1]!);
    if (method === "GET") {
      await assertExport(workspace, as, query);
      await workspace.stacks.reaching(() => workspace.events.exporting(as, query, { reason, link: true }));
    }
    return new Response(method === "HEAD" ? null : csvStream(workspace, as, query), {
      headers: {
        "Content-Type": `text/csv; charset=${String(query.encoding ?? "utf-8")}`, "Content-Disposition": `attachment; filename*=UTF-8''${csv[2]!.replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
        "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
      },
    });
  }
  // The address of a field stays the same when its file is replaced.
  const [, one, collection, record, field] = /^\/files\/(?:([\w-]+)|([a-z][a-z0-9_]*)\/([\w-]+)\/([A-Za-z]\w*))$/.exec(path) ?? [];
  if (!one && !collection) return null;
  const sign = one ? url.searchParams.get("sign") : null;
  const linked = sign ? workspace.shelf.linked(one!, Number(url.searchParams.get("until")), url.searchParams.get("by") ?? "", sign) : null;
  const info = linked?.info ?? (collection ? workspace.shelf.at(actor, collection, record!, field!) : workspace.shelf.get(actor, one!));
  const store = [blobs, ...others].find((b) => b?.name === info.store);
  const tag = `"${info.id}"`;
  const headers: Record<string, string> = {
    "Content-Type": info.type, "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes", ETag: tag,
    "Content-Disposition": `${INLINE.test(info.type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(info.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "cross-origin",
    // What a visitor may see can change with the record, so nobody keeps it for long. An address of a field is always checked again.
    "Cache-Control": !open || sign ? "private, no-store" : collection ? "public, no-cache" : "public, max-age=60",
  };
  if ((request.headers.get("If-None-Match") ?? "").split(",").some((t) => t.trim().replace(/^W\//, "") === tag)) return new Response(null, { status: 304, headers });
  const same = request.headers.get("If-Range");
  const range = !same || same === tag ? slice(request.headers.get("Range"), info.size) : null;
  if (range === "none") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${info.size}` } });
  const size = range ? range.to - range.from + 1 : info.size;
  const answer = {
    status: range ? 206 : 200,
    headers: { ...headers, "Content-Length": String(size), ...(range ? { "Content-Range": `bytes ${range.from}-${range.to}/${info.size}` } : {}) },
  };
  if (method === "HEAD") return new Response(null, answer);
  // Every part counts, so that asking for all but the first byte is no way around it.
  await workspace.stacks.reaching(() => workspace.events.opening(linked?.by ?? actor, info, { link: !!linked, ...(collection ? { at: { collection, record: record!, field: field! } } : {}) }));
  const body = info.size === 0 ? none : await store?.get(info.id, range ?? undefined);
  if (!body) return fail("not_found", "The content of the file is missing");
  return new Response(body as BodyInit, answer);
}

const progress = (u: { id: string; size: number; partSize: number; parts: Map<number, string> }) =>
  ({ upload: u.id, partSize: u.partSize, parts: Math.ceil(u.size / u.partSize), have: [...u.parts.keys()].sort((a, b) => a - b) });

/** One range, as players ask for it. Several at once are answered with the whole file, which is allowed. */
function slice(header: string | null, size: number): { from: number; to: number } | "none" | null {
  const [, a, b] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (a === undefined || (!a && !b)) return null;
  const from = a ? Number(a) : Math.max(0, size - Number(b));
  const to = a && b ? Math.min(Number(b), size - 1) : size - 1;
  if (a && b && Number(b) < from) return null;
  return from < size && from <= to ? { from, to } : "none";
}

/**
 * Moves files that are still in another store to the one in use, a little at a time.
 * A file is served from where it is until the copy is complete, so nobody notices.
 */
export async function tidy(backend: Backend, budget = 15_000) {
  const { workspace, blobs, others = [] } = backend;
  workspace.shelf.useStores(backend);
  const place = (name: string) => [blobs, ...others].find((b) => b?.name === name);
  if (workspace.shelf.resting()) return;
  const until = Date.now() + budget;
  try {
    if (blobs?.check && workspace.shelf.unproven === blobs.name) {
      await blobs.check();
      workspace.shelf.proven(blobs.name);
      workspace.shelf.rest(null);
    }
    for (const { id, store } of workspace.shelf.gone()) {
      await place(store)?.delete(id);
      workspace.shelf.forget(id);
    }
    for (const { id, store, token } of workspace.shelf.staleUploads()) {
      if (token) await place(store)?.abort(id, token);
      else await place(store)?.delete(id);
      workspace.shelf.endUpload(id);
    }
    while (blobs && Date.now() < until) {
      const file = workspace.shelf.misplaced();
      if (!file) break;
      const from = place(file.store)!;
      const get = async (range?: { from: number; to: number }) => (await from.get(file.id, range)) ?? Promise.reject(new Error(`The content of ${file.id} is missing in ${file.store}`));
      if (file.size <= PART) await blobs.put(file.id, file.size ? await get() : new Uint8Array(), file.type, file.size);
      else {
        let moving = workspace.shelf.moving(file.id);
        if (moving && moving.store !== blobs.name) {
          await place(moving.store)?.abort(file.id, moving.token);
          workspace.shelf.endUpload(file.id);
          moving = null;
        }
        if (!moving) {
          workspace.shelf.beginUpload(null, { ...file, partSize: partSize(file.size), token: await blobs.begin(file.id, file.type), store: blobs.name, kind: "move", mark: "" });
          moving = workspace.shelf.moving(file.id)!;
        }
        const count = Math.ceil(file.size / moving.partSize);
        for (let n = 1; n <= count && Date.now() < until; n++) {
          if (moving.parts.has(n)) continue;
          const at = (n - 1) * moving.partSize;
          const size = Math.min(moving.partSize, file.size - at);
          const tag = await blobs.part(file.id, moving.token, n, await get({ from: at, to: at + size - 1 }), size, at);
          workspace.shelf.addPart(file.id, n, tag);
          moving.parts.set(n, tag);
        }
        if (moving.parts.size < count) return;
        await blobs.finish(file.id, moving.token, Array.from({ length: count }, (_, i) => moving.parts.get(i + 1)!));
        workspace.shelf.endUpload(file.id);
      }
      // It may have been deleted for good in the meantime. Then the new copy goes as well.
      if (workspace.shelf.placed(file.id, blobs.name)) await from.delete(file.id);
      else await blobs.delete(file.id);
    }
    workspace.shelf.rest(null);
  } catch (e) {
    console.error(e);
    workspace.shelf.rest(e instanceof Error ? e.message : String(e));
  }
}
