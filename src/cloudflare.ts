import { DurableObject } from "cloudflare:workers";
import { type Blobs, handle, work } from "./http.ts";
import { PAGES, type Pages } from "./pages.ts";
import { PLUGINS } from "./plugins.ts";
import { Shop } from "./shop.ts";
import type { Db, SqlRow } from "./sql.ts";

interface Env {
  SHOP: DurableObjectNamespace<BantoShop>;
  FILES?: R2Bucket;
  BANTO_SETUP?: string;
}

/**
 * One shop is one Durable Object.
 * The database lives next to the code and no other request can interrupt a transaction, so the same engine runs as on Node.
 */
export class BantoShop extends DurableObject<Env> {
  /** Extend this class to give one Worker its own look. */
  protected readonly pages: Pages = PAGES;
  private readonly shop: Shop;
  private readonly blobs: Blobs | null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    const db: Db = {
      all: (sql, ...params) => storage.sql.exec(sql, ...params).toArray() as SqlRow[],
      tx: (fn) => storage.transactionSync(fn),
    };
    this.shop = new Shop(db, undefined, PLUGINS);
    const files = env.FILES;
    this.blobs = files
      ? {
          put: async (id, body, type) => void (await files.put(id, body, { httpMetadata: { contentType: type } })),
          get: async (id) => (await files.get(id))?.body ?? null,
          delete: (id) => files.delete(id),
        }
      : null;
  }

  override async fetch(request: Request): Promise<Response> {
    const response = await handle(request, {
      shop: this.shop,
      blobs: this.blobs,
      pages: this.pages,
      origin: request.headers.get("CF-Connecting-IP") ?? "",
      ...(this.env.BANTO_SETUP ? { setup: this.env.BANTO_SETUP } : {}),
    });
    await this.wake();
    return response;
  }

  /** Sends messages and runs jobs. Wakes only when needed, so an idle shop costs nothing. */
  override async alarm() {
    await work({ shop: this.shop, blobs: this.blobs }, this.env as unknown as Record<string, string>);
    await this.wake();
  }

  private async wake() {
    const next = this.shop.nextWake();
    if (next === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || next < set) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }
}

export default {
  fetch: (request: Request, env: Env) => env.SHOP.get(env.SHOP.idFromName("shop")).fetch(request),
};
