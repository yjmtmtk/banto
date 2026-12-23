import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { createRequire } from "node:module";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { type Blobs, handle, work } from "./http.ts";
import type { AnyPlugin } from "./plugin.ts";
import type { Pages } from "./pages.ts";
import { PLUGINS } from "./plugins.ts";
import { Shop } from "./shop.ts";
import type { Db, SqlRow, SqlValue } from "./sql.ts";

/** node:sqlite warns that it is experimental as soon as it loads. Silence only that. */
function loadSqlite(): typeof import("node:sqlite") {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning).includes("SQLite")) (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}

export function openDb(path: string): Db & { close(): void } {
  const { DatabaseSync: Database } = loadSqlite();
  const db: DatabaseSync = new Database(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  const statements = new Map<string, StatementSync>();
  return {
    all(sql: string, ...params: SqlValue[]) {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        if (statements.size > 500) statements.clear();
        // Remembering statements that change tables would mix up columns afterwards.
        if (/^\s*(SELECT|INSERT|UPDATE|DELETE)/i.test(sql)) statements.set(sql, statement);
      }
      return statement.all(...params) as SqlRow[];
    },
    tx(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    close: () => db.close(),
  };
}

export function fileBlobs(folder: string): Blobs {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = (id: string) => {
    if (!/^[\w-]+$/.test(id)) throw new Error("bad file id");
    return join(folder, id);
  };
  return {
    async put(id, body) {
      // A half-written file must not keep the real name.
      const temporary = join(folder, `.${randomUUID()}`);
      writeFileSync(temporary, body);
      renameSync(temporary, at(id));
    },
    async get(id) {
      return existsSync(at(id)) ? new Uint8Array(readFileSync(at(id))) : null;
    },
    async delete(id) {
      rmSync(at(id), { force: true });
    },
  };
}

export interface LocalShop {
  folder: string;
  shop: Shop;
  blobs: Blobs;
  close(): void;
}

/** Opens folder/.banto. Makes it if asked, and puts the keys of the owner and banto in keys.json. */
export function openLocal(folder: string, create = false, plugins: readonly AnyPlugin[] = PLUGINS): LocalShop & { created: boolean } {
  const home = join(folder, ".banto");
  const path = join(home, "shop.db");
  const created = !existsSync(path);
  if (created && !create) throw new Error(`There is no shop in ${folder}. Make one with banto init.`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (created) writeFileSync(join(home, ".gitignore"), "*\n");
  const db = openDb(path);
  chmodSync(path, 0o600);
  const shop = new Shop(db, undefined, plugins);
  if (!shop.isOpen) writeFileSync(join(home, "keys.json"), `${JSON.stringify(shop.open(), null, 2)}\n`, { mode: 0o600 });
  return { folder, shop, blobs: fileBlobs(join(home, "files")), created, close: () => db.close() };
}

export function localKeys(folder: string): { owner: string; banto: string; invite: string } {
  return JSON.parse(readFileSync(join(folder, ".banto", "keys.json"), "utf8"));
}

export async function serve(
  local: Pick<LocalShop, "shop" | "blobs">,
  options: { port?: number; host?: string; publicUrl?: string; trustProxy?: boolean; every?: number; pages?: Pages } = {},
): Promise<{ url: string; server: Server; stop: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  const server = createServer(async (req, res) => {
    try {
      const base = options.publicUrl ?? `http://${req.headers.host ?? `${host}:${options.port}`}`;
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (typeof value === "string") headers.set(name, value);
      const body = req.method === "GET" || req.method === "HEAD" ? null : (Readable.toWeb(req) as unknown as ReadableStream);
      const request = new Request(new URL(req.url ?? "/", base), { method: req.method ?? "GET", headers, ...(body ? { body, duplex: "half" } : {}) } as RequestInit);
      const forwarded = options.trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() : "";
      const response = await handle(request, { ...local, origin: forwarded || (req.socket.remoteAddress ?? ""), ...(options.pages ? { pages: options.pages } : {}) });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body && req.method !== "HEAD") Readable.fromWeb(response.body as unknown as NodeStream).pipe(res);
      else res.end();
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, resolve);
  });
  let working = false;
  const timer = setInterval(async () => {
    if (working) return;
    working = true;
    try {
      await work(local, process.env);
    } catch (e) {
      console.error(e);
    } finally {
      working = false;
    }
  }, options.every ?? 5000);
  timer.unref();
  const address = server.address() as { port: number };
  return {
    url: options.publicUrl ?? `http://${["0.0.0.0", "127.0.0.1"].includes(host) ? "localhost" : host}:${address.port}`,
    server,
    stop: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
