import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { pipeline as pipe, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { hear } from "./hear.ts";
import { fail } from "./errors.ts";
import { handle } from "./http.ts";
import { underWay } from "./imports.ts";
import { useMarkdown } from "./markdown.ts";
import type { Pages } from "./pages.ts";
import type { Db, SqlRow, SqlValue } from "./sql.ts";
import { type Blobs, type Content, counted, OWN, places } from "./store.ts";
import { work } from "./work.ts";
import type { Room } from "./trial.ts";
import { Workspace } from "./workspace.ts";

// The types of Workers, where a module cannot be made from bytes, hide this constructor.
useMarkdown(new (WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module)(readFileSync(new URL("./md2html.wasm", import.meta.url))));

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
  // secure_delete writes zeros over what is deleted. Without it, the text stays in the file until something else takes the place.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;");
  const statements = new Map<string, StatementSync>();
  let depth = 0;
  let took = 0;
  let erased = false;
  const clean = () => {
    // A database from before 0.4.3 has old text in its free places. Rewriting it once is enough.
    if (!Number(db.prepare("PRAGMA user_version").get()!.user_version)) db.exec("VACUUM; PRAGMA user_version = 1");
    // The log next to the file still holds the pages as they were.
    if (!db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()!.busy) erased = false;
  };
  const tryClean = () => {
    try {
      clean();
    } catch {
      // Another process is using it, or the disk is full. The erasing itself is done. The next time tries again.
    }
  };
  if (!db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()) db.exec("PRAGMA user_version = 1");
  else if (!db.prepare("PRAGMA user_version").get()!.user_version) tryClean();
  return {
    all(sql: string, ...params: SqlValue[]) {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        if (statements.size > 500) statements.clear();
        // Remembering statements that change tables would mix up columns afterwards.
        if (/^\s*(SELECT|INSERT|UPDATE|DELETE)/i.test(sql)) statements.set(sql, statement);
      }
      const began = performance.now();
      try {
        return statement.all(...params) as SqlRow[];
      } finally {
        took = performance.now() - began;
      }
    },
    tx(fn) {
      const name = `t${depth}`;
      db.exec(depth ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
      depth++;
      let result;
      try {
        result = fn();
        db.exec(depth > 1 ? `RELEASE ${name}` : "COMMIT");
      } catch (e) {
        db.exec(depth > 1 ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
        throw e;
      } finally {
        depth--;
      }
      if (erased && !depth) tryClean();
      return result;
    },
    cost: () => took / 1000,
    scrub: () => void (erased = true),
    close: () => db.close(),
  };
}

export function fileBlobs(folder: string): Blobs {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = (id: string) => {
    if (!/^[\w-]+$/.test(id)) throw new Error("bad file id");
    return join(folder, id);
  };
  const partial = (id: string) => join(folder, `.${id}.part`);
  const write = async (path: string, body: Content, size: number, start?: number) => {
    const from = body instanceof ReadableStream ? Readable.fromWeb(counted(body, size) as unknown as NodeStream) : Readable.from([body]);
    await pipeline(from, createWriteStream(path, start === undefined ? { mode: 0o600 } : { flags: "r+", start }));
  };
  return {
    name: OWN,
    async put(id, body, _type, size) {
      // A half-written file must not keep the real name.
      const temporary = join(folder, `.${randomUUID()}`);
      at(id);
      try {
        await write(temporary, body, size);
        renameSync(temporary, at(id));
      } catch (e) {
        rmSync(temporary, { force: true });
        throw e;
      }
    },
    async get(id, range) {
      if (!existsSync(at(id))) return null;
      return Readable.toWeb(createReadStream(at(id), range ? { start: range.from, end: range.to } : {})) as unknown as ReadableStream;
    },
    async delete(id) {
      rmSync(at(id), { force: true });
    },
    // Parts go straight to their place in one file, so finishing is only a rename.
    async begin(id) {
      at(id);
      writeFileSync(partial(id), "", { mode: 0o600 });
      return "part";
    },
    async part(id, _token, _n, body, size, from) {
      at(id);
      await write(partial(id), body, size, from);
      return "ok";
    },
    async finish(id) {
      // Already renamed when the answer to an earlier try was lost.
      if (existsSync(partial(id)) || !existsSync(at(id))) renameSync(partial(id), at(id));
    },
    async abort(id) {
      at(id);
      rmSync(partial(id), { force: true });
    },
  };
}

export interface LocalWorkspace {
  folder: string;
  workspace: Workspace;
  blobs: Blobs;
  others: Blobs[];
  copies: Rooms;
  close(): void;
}

const database = (folder: string) => join(folder, ".obanto", "workspace.db");
/** Copies the data and keys of a workspace to another folder, also while something uses it. Contents of files stay behind. */
export function copyLocal(folder: string, to: string) {
  const home = join(to, ".obanto");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, "workspace.db");
  rmSync(path, { force: true });
  const db = new (loadSqlite().DatabaseSync)(database(folder));
  try {
    db.prepare("VACUUM INTO ?").run(path);
  } finally {
    db.close();
  }
  chmodSync(path, 0o600);
  copyFileSync(join(folder, ".obanto", "keys.json"), join(home, "keys.json"));
}

interface Rooms {
  place: (token: string) => Room;
  close(): void;
  /** Words of pages that the installer added. */
  languages?: Pages["languages"];
}
/** The copies for trials are databases beside the one of the workspace. */
function rooms(folder: string): Rooms {
  const open = new Map<string, { workspace: Workspace; close(): void }>();
  const shut = (token: string) => {
    open.get(token)?.close();
    open.delete(token);
  };
  const at = (token: string) => (/^\w+$/.test(token) ? join(folder, ".obanto", "trials", `${token}.db`) : fail("invalid", "This is no name of a trial"));
  const get = (token: string, create: boolean): Workspace | null => {
    if (!existsSync(at(token))) {
      shut(token);
      if (!create) return null;
      mkdirSync(join(folder, ".obanto", "trials"), { recursive: true, mode: 0o700 });
    }
    const known = open.get(token);
    if (known) return known.workspace;
    const db = openDb(at(token));
    chmodSync(at(token), 0o600);
    const workspace = new Workspace(db);
    open.set(token, { workspace, close: db.close });
    return workspace;
  };
  const all: Rooms = {
    place: (token) => ({
      hear: async (message) => {
        const workspace = get(token, message.startsWith('{"do":"begin"'));
        return workspace ? await hear(workspace, message, all.languages) : '{"gone":true}';
      },
      end: async () => {
        shut(token);
        for (const more of ["", "-wal", "-shm"]) rmSync(at(token) + more, { force: true });
      },
      work: async () => {
        const workspace = get(token, false);
        if (workspace) await work({ workspace, blobs: null }, {});
      },
    }),
    close: () => { for (const token of [...open.keys()]) shut(token); },
  };
  return all;
}

export const hasLocal = (folder: string) => existsSync(database(folder));

/** Opens folder/.obanto. Makes it if asked, and puts the keys of the owner and banto in keys.json. */
export function openLocal(folder: string, create = false): LocalWorkspace & { created: boolean } {
  const home = join(folder, ".obanto");
  const path = database(folder);
  const created = !existsSync(path);
  if (created && !create) throw new Error(`There is no workspace in ${folder}. Make one with init, or connect to one far away with login.`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (created) writeFileSync(join(home, ".gitignore"), "*\n");
  const db = openDb(path);
  chmodSync(path, 0o600);
  const workspace = new Workspace(db);
  if (!workspace.people.isOpen) writeFileSync(join(home, "keys.json"), `${JSON.stringify(workspace.people.open(), null, 2)}\n`, { mode: 0o600 });
  const found = places(fileBlobs(join(home, "files")), process.env);
  if (found.problem) console.error(`${found.problem}. Files stay in ${join(home, "files")} until this is right.`);
  workspace.shelf.useStores(found);
  // The settings may just have been corrected, so do not wait to try them again.
  if (workspace.shelf.unproven) workspace.shelf.rest(null);
  const copies = rooms(folder);
  workspace.trial.place = copies.place;
  return { folder, workspace, ...found, blobs: found.blobs!, copies, created, close: () => (copies.close(), db.close()) };
}

export function localKeys(folder: string): { owner: string; banto: string; invite: string } {
  return JSON.parse(readFileSync(join(folder, ".obanto", "keys.json"), "utf8"));
}


export async function serve(
  local: Pick<LocalWorkspace, "workspace" | "blobs"> & { others?: Blobs[]; copies?: Rooms },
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
      const response = await handle(request, { ...local, secrets: process.env, origin: forwarded || (req.socket.remoteAddress ?? ""), ...(options.pages ? { pages: options.pages } : {}), ...(process.env.OBANTO_RECOVER ? { recover: process.env.OBANTO_RECOVER } : {}) });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body && req.method !== "HEAD") pipe(Readable.fromWeb(response.body as unknown as NodeStream), res, () => {});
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
  if (local.copies && options.pages?.languages) local.copies.languages = options.pages.languages;
  local.workspace.post.hasSecret = (name) => !!process.env[name];
  let working: Promise<void> | null = null;
  let stopped = false;
  const round = async () => {
    if (working || stopped) return;
    working = work(local, process.env).catch((e) => console.error(e));
    await working;
    working = null;
    if (local.workspace.busy) setTimeout(round, 200).unref();
  };
  // Jobs that were due while nothing ran come first, so that the first answers already count them. A very long list goes on behind.
  const until = Date.now() + 10_000;
  try {
    if (local.workspace.jobs.overdue().length) do await local.workspace.stacks.reaching(() => local.workspace.tick()); while (local.workspace.busy && Date.now() < until);
  } catch (e) {
    console.error(e);
  }
  const timer = setInterval(round, options.every ?? 5000);
  timer.unref();
  const address = server.address() as { port: number };
  const url = options.publicUrl ?? `http://${["0.0.0.0", "127.0.0.1"].includes(host) ? "localhost" : host}:${address.port}`;
  if (options.publicUrl || !local.workspace.base) local.workspace.base = url;
  return {
    url,
    server,
    // Whoever stops it closes the database next, so nothing may be in the middle of something.
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await working;
      await underWay(local.workspace);
    },
  };
}
