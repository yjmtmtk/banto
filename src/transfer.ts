import { randomUUID } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import { api, type Request_ } from "./connect.ts";
import { ObantoError, fail } from "./errors.ts";
import { PART, partSize } from "./files.ts";
import type { Data } from "./types.ts";

/** fetch adds the length by itself, but a request answered inside this process has to carry it. */
const sized = (body: Uint8Array): RequestInit => ({ body: body as BodyInit, headers: { "Content-Length": String(body.byteLength) } });

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".heic": "image/heic", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".zip": "application/zip",
};

/** Sends one file, reading only one part at a time. Running it again after it stopped sends what is missing. */
export async function sendFile(request: Request_, path: string, name = basename(path), as?: string): Promise<Data> {
  const file = await open(path);
  try {
    const { size, mtimeMs } = await file.stat();
    const read = async (from: number, length: number) => {
      const bytes = Buffer.alloc(length);
      for (let at = 0; at < length; ) {
        const { bytesRead } = await file.read(bytes, at, length - at, from + at);
        if (!bytesRead) fail("conflict", "The file changed while it was being sent");
        at += bytesRead;
      }
      return bytes;
    };
    const ask = async (to: string, init: RequestInit): Promise<Data> => {
      for (let wait = 1000; ; wait *= 2) {
        const body = await request(to, init).then((r) => r.json() as Promise<Data>).catch((e: Error) => ({ error: { code: "internal", message: e.message } }) as Data);
        if (!body.error) return body;
        if ((body.error as Data).code !== "internal" || wait > 16_000) throw Object.assign(new Error(), { body });
        await new Promise((next) => setTimeout(next, wait));
      }
    };
    const type = as ?? TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
    if (size <= PART) {
      const { body, headers } = sized(await read(0, size));
      return await ask(`/api/files?name=${encodeURIComponent(name)}`, { method: "POST", body: body!, headers: { ...(headers as Record<string, string>), "Content-Type": type } });
    }
    const { upload, partSize, parts, have } = (await ask("/api/uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, type, size, mark: String(mtimeMs) }) })) as unknown as { upload: string; partSize: number; parts: number; have: number[] };
    for (let n = 1; n <= parts; n++) {
      if (have.includes(n)) continue;
      const from = (n - 1) * partSize;
      await ask(`/api/uploads/${upload}/${n}`, { method: "PUT", ...sized(await read(from, Math.min(partSize, size - from))) });
      if (process.stderr.isTTY) process.stderr.write(`\r${Math.floor((n / parts) * 100)}%${n === parts ? "\n" : ""}`);
    }
    return await ask(`/api/uploads/${upload}`, { method: "POST" });
  } finally {
    await file.close();
  }
}

/**
 * Writes a file for a person next to its place, and puts it there once it is complete. Whatever stops it on the way, a refusal or a broken connection,
 * leaves no half of it, and what had that name before stays as it was.
 */
export async function complete<T>(path: string, write: (part: string) => Promise<T>): Promise<T> {
  // Such as /dev/stdout, which is not to be replaced. A link goes on pointing to the file.
  const known = existsSync(path);
  if (known && !statSync(path).isFile()) return write(path);
  const place = known ? realpathSync(path) : path;
  const part = `${place}.${process.pid}.part`;
  const stopped = () => {
    rmSync(part, { force: true });
    process.exit(130);
  };
  process.once("SIGINT", stopped).once("SIGTERM", stopped);
  try {
    writeFileSync(part, "", { mode: 0o600 });
    const result = await write(part);
    renameSync(part, place);
    return result;
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  } finally {
    process.off("SIGINT", stopped).off("SIGTERM", stopped);
  }
}

/** Everything in a workspace, in one file. reason is for a workspace that takes down exports, or lets none go without one. */
export async function exportTo(request: Request_, path: string, { contents = true, reason }: { contents?: boolean; reason?: string | undefined } = {}): Promise<{ files: number; lost: string[] }> {
  return complete(path, async (part) => {
    const { tables } = (await api(request, "dump", {})) as { tables: string[] };
    const files: { id: string; name: string; size: number; gone: number }[] = [];
    const write = (line: Data) => appendFileSync(part, `${JSON.stringify(line)}\n`);
    // A page of a table is a line, and so is a file. However much there is, it is never in memory all at once.
    for (const table of tables)
      for (let offset: number | null = 0; offset !== null; ) {
        const page = (await api(request, "dump", { table, offset, ...(reason ? { reason } : {}) })) as { rows: unknown[]; next: number | null };
        write({ obanto: 2, rows: { [table]: page.rows } });
        if (contents && table === "files") files.push(...(page.rows as typeof files).filter((f) => !f.gone));
        offset = page.next;
      }
    write({ obanto: 2, end: true });
    const lost: string[] = [];
    for (const file of files) {
      // A large file takes several lines, one for each part.
      const step = partSize(file.size);
      for (let from = 0, n = 1; from < Math.max(file.size, 1); from += step, n++) {
        const response = await request(`/files/${file.id}`, file.size > step ? { headers: { Range: `bytes=${from}-${from + step - 1}` } } : {});
        if (!response.ok) {
          lost.push(file.name);
          break;
        }
        write({ file: file.id, ...(file.size > step ? { part: n } : {}), base64: Buffer.from(await response.arrayBuffer()).toString("base64") });
      }
    }
    return { files: files.length - lost.length, lost };
  });
}

type Rows = Record<string, unknown[]>;
/** How much of the tables goes over at once, in characters. */
const LOAD = 4_000_000;

/** Sends tables to an empty workspace as they are read, a part at a time. What fits in one goes as one. */
function loading(request: Request_) {
  const run = randomUUID();
  let [rows, size, part]: [Rows, number, number] = [{}, 0, 0];
  const send = async (more: Data) => {
    const tables = rows;
    [rows, size] = [{}, 0];
    return await api(request, "load", { tables, ...more });
  };
  return {
    async add(tables: Rows) {
      for (const [name, all] of Object.entries(tables))
        for (const row of all) {
          const length = JSON.stringify(row).length;
          if (size && size + length > LOAD) await send({ run, part: ++part });
          (rows[name] ??= []).push(row);
          size += length;
        }
    },
    end: () => send(part ? { run, part: part + 1, last: true } : {}),
  };
}

const noExport = () => fail("invalid", "This is not an Obanto export, or it was cut off");
/** One line of the file. The last one of a file that was cut off ends halfway. */
function readLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return noExport();
  }
}

/** With again, goes on after an import that broke off: what is there already is no mistake. */
export async function importFrom(request: Request_, path: string, again = false): Promise<Data> {
  let loaded: Data | null = null;
  let files = 0;
  const load = loading(request);
  const there = (e: unknown) => {
    if (!again || !(e instanceof ObantoError) || e.code !== "refused") throw e;
    loaded = { loaded: 0 };
  };
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    // Until 0.44.0 the first line held all tables.
    const part = readLine(line) as { tables?: Rows; rows?: Rows; end?: boolean; file?: string; part?: number; base64?: string };
    const tables = part.tables ?? part.rows;
    if (tables && !loaded) await load.add(tables).catch(there);
    if (tables || part.end) {
      if ((part.tables || part.end) && !loaded) await load.end().then((done) => { loaded = done; }, there);
    } else if (!loaded) noExport();
    else if (part.file && part.part) {
      const { upload, parts, have } = (await api(request, "uploads", { restore: part.file })) as { upload?: string; parts: number; have: number[] };
      if (!upload || have.includes(part.part)) continue;
      const check = async (response: Response) => {
        if (!response.ok) throw Object.assign(new Error(), { body: await response.json() });
      };
      await check(await request(`/api/uploads/${upload}/${part.part}`, { method: "PUT", ...sized(Buffer.from(part.base64 ?? "", "base64")) }));
      if (have.length + 1 === parts) {
        await check(await request(`/api/uploads/${upload}`, { method: "POST" }));
        files++;
      }
    } else if (part.file) {
      const response = await request(`/api/files/${part.file}`, { method: "PUT", ...sized(Buffer.from(part.base64 ?? "", "base64")) });
      if (!response.ok) throw Object.assign(new Error(), { body: await response.json() });
      files++;
    }
  }
  return { ...((loaded as Data | null) ?? noExport()), files };
}
