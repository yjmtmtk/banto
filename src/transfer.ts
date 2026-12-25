import { appendFileSync, createReadStream, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import { api, type Request_ } from "./connect.ts";
import { BantoError, fail } from "./errors.ts";
import { PART, partSize } from "./files.ts";
import type { Outgoing } from "./plugin.ts";
import type { Data } from "./types.ts";

/** fetch adds the length by itself, but a request answered inside this process has to carry it. */
const sized = (body: Uint8Array): RequestInit => ({ body: body as BodyInit, headers: { "Content-Length": String(body.byteLength) } });

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".heic": "image/heic", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".zip": "application/zip",
};

/** Sends a file of this computer. */
export async function sendFile(request: Request_, path: string, name = basename(path), as?: string): Promise<Data> {
  const file = await open(path);
  try {
    const { size, mtimeMs } = await file.stat();
    return await send(request, {
      name, type: as ?? TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", size, mark: String(mtimeMs),
      async read(from, length) {
        const bytes = Buffer.alloc(length);
        for (let at = 0; at < length; ) {
          const { bytesRead } = await file.read(bytes, at, length - at, from + at);
          if (!bytesRead) fail("conflict", "The file changed while it was being sent");
          at += bytesRead;
        }
        return bytes;
      },
    });
  } finally {
    await file.close();
  }
}

/** Sends what can be read in pieces, wherever it comes from, one part at a time. Running it again after it stopped sends what is missing. */
export async function send(request: Request_, { name, type, size, mark, read }: Outgoing): Promise<Data> {
  const ask = async (to: string, init: RequestInit): Promise<Data> => {
    for (let wait = 1000; ; wait *= 2) {
      const body = await request(to, init).then((r) => r.json() as Promise<Data>).catch((e: Error) => ({ error: { code: "internal", message: e.message } }) as Data);
      if (!body.error) return body;
      if ((body.error as Data).code !== "internal" || wait > 16_000) throw Object.assign(new Error(), { body });
      await new Promise((next) => setTimeout(next, wait));
    }
  };
  if (size <= PART) {
    const { body, headers } = sized(await read(0, size));
    return await ask(`/api/files?name=${encodeURIComponent(name)}`, { method: "POST", body: body!, headers: { ...(headers as Record<string, string>), "Content-Type": type } });
  }
  const { upload, partSize, parts, have } = (await ask("/api/uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, type, size, mark }) })) as unknown as { upload: string; partSize: number; parts: number; have: number[] };
  for (let n = 1; n <= parts; n++) {
    if (have.includes(n)) continue;
    const from = (n - 1) * partSize;
    await ask(`/api/uploads/${upload}/${n}`, { method: "PUT", ...sized(await read(from, Math.min(partSize, size - from))) });
    if (process.stderr.isTTY) process.stderr.write(`\r${Math.floor((n / parts) * 100)}%${n === parts ? "\n" : ""}`);
  }
  return await ask(`/api/uploads/${upload}`, { method: "POST" });
}

/** Everything in a workspace, in one file. */
export async function exportTo(request: Request_, path: string, contents = true): Promise<{ files: number; lost: string[] }> {
  const { tables } = (await api(request, "dump", {})) as { tables: string[] };
  const out: Record<string, unknown[]> = {};
  for (const table of tables) {
    out[table] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page = (await api(request, "dump", { table, offset })) as { rows: unknown[]; next: number | null };
      out[table].push(...page.rows);
      offset = page.next;
    }
  }
  // The first line holds the tables, then one file per line. Even many pictures are never in memory all at once.
  writeFileSync(path, `${JSON.stringify({ banto: 1, tables: out })}\n`, { mode: 0o600 });
  const files = (out.files as { id: string; name: string; size: number; gone: number }[]).filter((f) => contents && !f.gone);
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
      appendFileSync(path, `${JSON.stringify({ file: file.id, ...(file.size > step ? { part: n } : {}), base64: Buffer.from(await response.arrayBuffer()).toString("base64") })}\n`);
    }
  }
  return { files: files.length - lost.length, lost };
}

/** With again, goes on after an import that broke off: what is there already is no mistake. */
export async function importFrom(request: Request_, path: string, again = false): Promise<Data> {
  let loaded: Data | null = null;
  let files = 0;
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const part = JSON.parse(line) as { tables?: unknown; file?: string; part?: number; base64?: string };
    if (part.tables) loaded = await api(request, "load", { tables: part.tables }).catch((e: unknown) => {
      if (again && e instanceof BantoError && e.code === "refused") return { loaded: 0 };
      throw e;
    });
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
  return { ...(loaded ?? fail("invalid", "This is not a Banto export")), files };
}
