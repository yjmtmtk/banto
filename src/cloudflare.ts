import { DurableObject } from "cloudflare:workers";
import { handle, work } from "./http.ts";
import { useMarkdown } from "./markdown.ts";
import md2html from "./md2html.wasm";
import { PAGES, type Pages } from "./pages.ts";
import { PLUGINS } from "./plugins.ts";
import { Workspace } from "./workspace.ts";
import type { Db, SqlRow } from "./sql.ts";
import { type Blobs, type Content, OWN, type Places, places, type Sized } from "./store.ts";

useMarkdown(md2html);
const FEW_ROWS = 1000;

interface Env {
  SHOP: DurableObjectNamespace<BantoShop>;
  FILES?: R2Bucket;
  BANTO_SETUP?: string;
  BANTO_RECOVER?: string;
  /** An S3-compatible store instead of R2, as JSON. See docs/files.md. */
  BANTO_FILES?: string;
  BANTO_FILES_FROM?: string;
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

/**
 * One workspace is one Durable Object.
 * The database lives next to the code and no other request can interrupt a transaction, so the same engine runs as on Node.
 */
/** The names BantoShop, SHOP and "shop" are where the data lives on Cloudflare. Changing one would leave it behind. */
export class BantoShop extends DurableObject<Env> {
  /** Extend this class to give one Worker its own look. */
  protected readonly pages: Pages = PAGES;
  private readonly workspace: Workspace;
  private readonly places: Places;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    let read = 0;
    const db: Db = {
      all: (sql, ...params) => {
        const cursor = storage.sql.exec(sql, ...params);
        const rows = cursor.toArray() as SqlRow[];
        read = cursor.rowsRead;
        return rows;
      },
      // A few rows take no time worth looking up how long they are.
      cost: (length) => {
        const rows = read;
        return (rows * (rows < FEW_ROWS ? 1 : 0.7 + length() * 0.0016)) / 1e6;
      },
      tx: (fn) => storage.transactionSync(fn),
    };
    this.workspace = new Workspace(db, undefined, PLUGINS);
    const sized: Sized = (body, size) => body.pipeThrough(new FixedLengthStream(size));
    const found = places(env.FILES ? bucket(env.FILES, sized) : null, env as unknown as Record<string, unknown>, sized);
    this.places = found;
    this.workspace.useStores(found);
    this.workspace.hasSecret = (name) => !!(env as unknown as Record<string, unknown>)[name];
    this.workspace.wake = () => void ctx.waitUntil(this.wake());
    // The settings may just have been corrected, so do not wait to try them again.
    if (this.workspace.unproven) this.workspace.restFiles(null);
  }

  override async fetch(request: Request): Promise<Response> {
    const response = await handle(request, {
      workspace: this.workspace,
      ...this.places,
      pages: this.pages,
      secrets: this.env as unknown as Record<string, string>,
      origin: request.headers.get("CF-Connecting-IP") ?? "",
      ...(this.env.BANTO_SETUP ? { setup: this.env.BANTO_SETUP } : {}),
      ...(this.env.BANTO_RECOVER ? { recover: this.env.BANTO_RECOVER } : {}),
    });
    await this.wake();
    return response;
  }

  /** Sends messages and runs jobs. Wakes only when needed, so an idle workspace costs nothing. */
  override async alarm() {
    await work({ workspace: this.workspace, ...this.places }, this.env as unknown as Record<string, string>);
    await this.wake();
  }

  private async wake() {
    const next = this.workspace.nextWake();
    if (next === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || next < set) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }
}

export default {
  fetch: (request: Request, env: Env) => env.SHOP.get(env.SHOP.idFromName("shop")).fetch(request),
};
