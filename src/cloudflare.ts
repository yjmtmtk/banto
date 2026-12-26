import { DurableObject } from "cloudflare:workers";
import { ObantoError, fail } from "./errors.ts";
import { hear } from "./hear.ts";
import { handle } from "./http.ts";
import { sha256 } from "./ids.ts";
import { useMarkdown } from "./markdown.ts";
import md2html from "./md2html.wasm";
import { PAGES, type Pages } from "./pages.ts";
import { after, aim, alarmFor, type Kept, keep, moment, pieces, since } from "./rewind.ts";
import { type Db, recall, remember, type SqlRow } from "./sql.ts";
import { type Blobs, type Content, OWN, type Places, places, type Sized } from "./store.ts";
import { work } from "./work.ts";
import { Workspace } from "./workspace.ts";

useMarkdown(md2html);
const FEW_ROWS = 1000;

interface Env {
  WORKSPACE: DurableObjectNamespace<ObantoWorkspace>;
  FILES?: R2Bucket;
  OBANTO_SETUP?: string;
  OBANTO_RECOVER?: string;
  /** Only there while `obanto rewind` runs. */
  OBANTO_REWIND?: string;
  /** An S3-compatible store instead of R2, as JSON. See docs/files.md. */
  OBANTO_FILES?: string;
  OBANTO_FILES_FROM?: string;
}

function bucket(r2: R2Bucket, sized: Sized): Blobs {
  const known = (body: Content, size: number) => (body instanceof ReadableStream ? sized(body, size) : body);
  return {
    name: OWN,
    put: async (id, body, type, size) => void (await r2.put(id, known(body, size), { httpMetadata: { contentType: type } })),
    get: async (id, range) => (await r2.get(id, range ? { range: { offset: range.from, length: range.to - range.from + 1 } } : {}))?.body ?? null,
    delete: (id) => r2.delete(id),
    begin: async (id, type) => (await r2.createMultipartUpload(id, { httpMetadata: { contentType: type } })).uploadId,
    part: async (id, token, n, body, size) => (await r2.resumeMultipartUpload(id, token).uploadPart(n, known(body, size))).etag,
    finish: async (id, token, tags) => {
      await r2.resumeMultipartUpload(id, token).complete(tags.map((etag, i) => ({ partNumber: i + 1, etag })));
    },
    abort: (id, token) => r2.resumeMultipartUpload(id, token).abort(),
  };
}

const refusal = (e: unknown, words = "Something went wrong inside Obanto") => {
  if (!(e instanceof ObantoError)) console.error(e);
  const known = e instanceof ObantoError ? e : new ObantoError("internal", words);
  return Response.json(known.toJSON(), { status: known.status });
};
const unavailable = (e: unknown) => fail("refused", `Cloudflare has no copy of that moment: ${e instanceof Error ? e.message : String(e)}`);

/**
 * One workspace is one Durable Object.
 * The database lives next to the code and no other request can interrupt a transaction, so the same engine runs as on Node.
 */
/** The names ObantoWorkspace, WORKSPACE and "workspace" are where the data lives on Cloudflare. Changing one would leave it behind. */
export class ObantoWorkspace extends DurableObject<Env> {
  /** Extend this class to give one Worker its own look. */
  protected readonly pages: Pages = PAGES;
  private readonly db: Db;
  private readonly places: Places;
  private workspace: Promise<Workspace> | null = null;
  /** On the way back to an earlier moment. What is written now would be lost. */
  private leaving = false;
  private written = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    let read = 0;
    this.db = {
      all: (sql, ...params) => {
        const cursor = storage.sql.exec(sql, ...params);
        const rows = cursor.toArray() as SqlRow[];
        read = cursor.rowsRead;
        return rows;
      },
      // A few rows take no time worth looking up how long they are.
      cost: (length, each) => {
        const rows = read;
        return rows * Math.max(each, (rows < FEW_ROWS ? 1 : 0.7 + length() * 0.0016) / 1e6);
      },
      tx: (fn) => {
        this.stay();
        this.written++;
        return storage.transactionSync(fn);
      },
    };
    const sized: Sized = (body, size) => body.pipeThrough(new FixedLengthStream(size));
    this.places = places(env.FILES ? bucket(env.FILES, sized) : null, env as unknown as Record<string, unknown>, sized);
  }

  /** The workspace, opened once. When that fails, the next request tries again. */
  private open(): Promise<Workspace> {
    this.stay();
    return (this.workspace ??= this.start().catch((e) => {
      this.workspace = null;
      throw e;
    }));
  }

  private stay() {
    if (this.leaving) fail("too_many", "The workspace is going back to an earlier moment", "Try again in a few seconds.");
  }

  private async start(): Promise<Workspace> {
    const { env } = this;
    // Whoever takes the workspace back sets the secret first and removes it last, so at any other time nobody has to be asked.
    const kept = env.OBANTO_REWIND ? await this.pending() : null;
    const workspace = new Workspace(this.db);
    if (kept) {
      await this.remember(workspace);
      workspace.eraser.afterReturn(kept);
      // The alarm came back with the database, but nobody goes by it any more. It would keep a new one from being set.
      await this.ctx.storage.deleteAlarm();
      await this.beside().forget();
    }
    workspace.shelf.useStores(this.places);
    workspace.post.hasSecret = (name) => !!(env as unknown as Record<string, unknown>)[name];
    workspace.wake = () => void this.ctx.waitUntil(this.wake(workspace));
    if (!workspace.copy.about) workspace.trial.place = (token) => {
      const room = env.WORKSPACE.get(env.WORKSPACE.idFromName(`trial ${token}`));
      return { hear: (message) => room.hear(message), end: () => room.vanish() };
    };
    // The settings may just have been corrected, so do not wait to try them again.
    if (workspace.shelf.unproven) workspace.shelf.rest(null);
    await this.remember(workspace);
    return workspace;
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/api/rewind") return this.rewind(request);
    let workspace: Workspace;
    try {
      workspace = await this.open();
    } catch (e) {
      return refusal(e);
    }
    const response = await handle(request, {
      workspace,
      ...this.places,
      pages: this.pages,
      secrets: this.env as unknown as Record<string, string>,
      origin: request.headers.get("CF-Connecting-IP") ?? "",
      ...(this.env.OBANTO_SETUP ? { setup: this.env.OBANTO_SETUP } : {}),
      ...(this.env.OBANTO_RECOVER ? { recover: this.env.OBANTO_RECOVER } : {}),
    });
    await this.wake(workspace);
    await this.remember(workspace);
    return response;
  }

  /** Sends messages and runs jobs. Wakes only when needed, so an idle workspace costs nothing. */
  override async alarm() {
    // A copy that is gone may have been set to wake by what was still going on in it. It must not begin anew.
    if (!this.db.all("SELECT 1 FROM sqlite_master WHERE name = 'meta'").length) return;
    const workspace = await this.open();
    if ((workspace.copy.over ?? Infinity) <= Date.now()) return this.vanish();
    await work({ workspace, ...this.places }, this.env as unknown as Record<string, string>);
    await this.wake(workspace);
    await this.remember(workspace);
  }

  /** Notes where the history is now, for the next change. */
  private async remember(workspace: Workspace) {
    if (workspace.mark !== null || this.leaving) return;
    const { written } = this;
    const mark = await this.ctx.storage.getCurrentBookmark().catch(() => null);
    if (written === this.written) workspace.mark = mark;
  }

  private async wake(workspace: Workspace) {
    const next = workspace.nextWake();
    if (next === null) return;
    const at = alarmFor(next, await this.ctx.storage.getAlarm(), Date.now());
    if (at !== null) await this.ctx.storage.setAlarm(at);
  }

  // ---- Back to an earlier moment. For whoever holds the Cloudflare account: no key of the workspace opens it. ----

  private async rewind(request: Request): Promise<Response> {
    try {
      const { OBANTO_REWIND: secret } = this.env;
      const key = request.headers.get("Authorization")?.replace(/^Bearer /, "");
      if (request.method !== "POST" || !secret || secret.length < 16 || !key || sha256(key) !== sha256(secret)) fail("unauthorized", "Only obanto rewind can do this");
      const input = (await request.json()) as { to?: string; back?: boolean; token?: string };
      if (this.leaving) return Response.json({ leaving: true });
      if (!this.db.all("SELECT 1 FROM sqlite_master WHERE name = 'meta'").length) fail("refused", "There is no workspace here yet");
      const last = () => JSON.parse(recall(this.db, "rewound") ?? "null") as (Pick<Kept, "token" | "at" | "to" | "undo"> & { last: string | null }) | null;
      if (!input.back && input.to === undefined) {
        await this.wake(await this.open());
        return Response.json({ last: last() });
      }
      const now = new Date();
      // A workspace that went back but does not open there was never put in order. What was kept then still holds.
      const unfinished = await this.pending();
      const before = unfinished ?? last();
      if (input.back && !before) fail("refused", "This workspace never went back");
      const to = input.back ? before!.at : moment(this.db, input.to, now);
      const { storage } = this.ctx;
      const { seq, mark } = input.back ? { seq: after(this.db, to), mark: before!.undo } : aim(this.db, to);
      const bookmark = mark ?? (await storage.getBookmarkForTime(Date.parse(to)).catch(unavailable));
      if (!input.token) return Response.json({ to, exact: !!mark, unfinished: !!unfinished, ...since(this.db, seq) });

      this.leaving = true;
      try {
        remember(this.db, "rewinding", input.token);
        await storage.sync();
        const undo = unfinished?.undo ?? (await storage.getCurrentBookmark());
        const kept = keep(this.db, { token: input.token, at: now.toISOString(), to, undo });
        if (unfinished) Object.assign(kept, unfinished, { token: input.token, to }, Object.fromEntries((["erased", "emptied", "files", "gone"] as const).map((n) => [n, [...(unfinished[n] ?? []), ...(kept[n] ?? [])]])));
        const beside = this.beside();
        await beside.forget();
        for (const [n, piece] of pieces(kept).entries()) await beside.keep(n, piece);
        await storage.onNextSessionRestoreBookmark(bookmark);
      } catch (e) {
        this.leaving = false;
        throw e;
      }
      setTimeout(() => this.ctx.abort("Going back to an earlier moment"), 500);
      return Response.json({ leaving: true });
    } catch (e) {
      return refusal(e, e instanceof Error ? e.message : String(e));
    }
  }

  /** What was kept for after the way back, if the database did go back. */
  private async pending(): Promise<Kept | null> {
    const beside = this.beside();
    const text = await beside.kept();
    if (!text) return null;
    const kept = JSON.parse(text) as Kept;
    const known = this.db.all("SELECT 1 FROM sqlite_master WHERE name = 'meta'").length ? this.db.all("SELECT value FROM meta WHERE key IN ('rewinding', 'rewound')").map((r) => String(r.value)) : [];
    if (!known.some((value) => value.includes(kept.token))) return kept;
    // It stopped before the database went, or all was put in order already.
    await beside.forget();
    return null;
  }

  // ---- As a copy for a trial. Only the object of the real workspace calls these: nothing from outside leads here. ----

  async hear(message: string): Promise<string> {
    // Asking for one that is gone must not make it anew.
    if (!message.startsWith('{"do":"begin"') && !this.db.all("SELECT 1 FROM sqlite_master WHERE name = 'meta'").length) return '{"gone":true}';
    const workspace = await this.open();
    const answer = await hear(workspace, message, this.pages.languages);
    await this.wake(workspace);
    return answer;
  }
  async vanish(): Promise<void> {
    this.workspace = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** The whole database goes back, so what has to outlive that lies in another object. */
  private beside() {
    return this.env.WORKSPACE.get(this.env.WORKSPACE.idFromName(`beside ${this.ctx.id}`));
  }
  keep(n: number, piece: string) {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS kept (n INTEGER PRIMARY KEY, piece TEXT NOT NULL)");
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO kept(n,piece) VALUES(?,?)", n, piece);
  }
  kept(): string {
    if (!this.db.all("SELECT 1 FROM sqlite_master WHERE name = 'kept'").length) return "";
    return this.db.all("SELECT piece FROM kept ORDER BY n").map((r) => r.piece).join("");
  }
  forget() {
    this.ctx.storage.sql.exec("DROP TABLE IF EXISTS kept");
  }
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> => env.WORKSPACE.get(env.WORKSPACE.idFromName("workspace")).fetch(request),
};
