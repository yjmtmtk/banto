#!/usr/bin/env node
import { open } from "node:fs/promises";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { deploy, onlineAt, rewind } from "./deploy.ts";
import { BantoError, fail } from "./errors.ts";
import { PART, partSize } from "./files.ts";
import { handle } from "./http.ts";
import { newId } from "./ids.ts";
import { handleMcp } from "./mcp.ts";
import { loggedIn, login, WAIT, logout, workspacesKnown, workspaceUrl } from "./login.ts";
import { hasLocal, type LocalWorkspace, localKeys, openLocal, serve } from "./node.ts";
import { STANDARD, WAIT_MAX, waits } from "./ops.ts";
import type { Data, Field } from "./types.ts";
import { follow, upgrade } from "./upgrade.ts";
import { VERSION } from "./version.ts";

/** The states of an import that has not ended. */
const ON_THE_WAY = ["checking", "running", "taking back"];
const SELF = fileURLToPath(import.meta.url);
/** From npm it has a name. From a copy of the repository it is found by its path. */
const NAMED = /[\\/]node_modules[\\/]/.test(SELF);
const BANTO = NAMED ? "banto" : `node ${/\s/.test(SELF) ? JSON.stringify(SELF) : SELF}`;

const LOCAL = "http://localhost:8787";

const PRESETS = fileURLToPath(new URL("../blueprints/", import.meta.url));

const HELP = `banto: a business backend that AI runs and people decide

Start
  banto init [folder] [--preset booking|stock|approval|news] [--lang ja]   make a workspace
  banto serve [--port 8787]                                                run it
  banto mcp                                                                run it as tools for an AI (stdio)
  banto deploy [--name my-workspace] [--temporary]                         put it on Cloudflare
  banto upgrade [--look] [--to 0.2.1]                                      bring Banto and this workspace to the newest version
  banto rewind --to "2027-01-31 09:30"                                     take the whole workspace on Cloudflare back, up to 30 days (--back undoes it)

Use
  banto describe [collection]
  banto find bookings --where "state == 'confirmed'" --sort -createdAt
  banto create bookings name=Smith seats=2 -m "by phone"
  banto update bookings <id> note=window --preview
  banto <action in the blueprint> <id> refund=30
  banto summarize bookings --group "month(createdAt)" --measures '{"guests":"sum(seats)"}'

When something waits for a person
  banto wait <id>                shows the page if the workspace is here, and returns as soon as they decide
  banto asks                     what is waiting

Decide as a person (with the owner's key)
  banto approve <id> --owner     approve
  banto decline <id> --owner     decline

Change the workspace
  banto blueprint --guide        how to write a blueprint
  banto plan blueprint.json      see what would change
  banto apply blueprint.json     change it (--patch '{…}' sends only what changes)

History
  banto journal [collection] [id]
  banto undo <tx>

Other operations: ${STANDARD.map((o) => o.name).filter((n) => !/^(describe|find|create|update|summarize|asks|decide|blueprint|plan|apply|journal|undo|load|dump)$/.test(n)).join(", ")}
Move: banto export workspace.json --owner / banto import workspace.json --owner
Website: banto draw /news/opening            what a visitor gets, as HTML (--out page.html writes it to a file)
      banto draw @page.html [news/slug/opening]    the same for a page of your own site, through /draw
CSV:  banto read-csv customers.csv customers        headings, first rows, which column could go where
      banto import-csv customers.csv customers --key code --columns '{"No.":"code","Name":"name"}' --preview
      banto export-csv customers --out customers.csv
Files: banto upload film.mp4     any size; after a stop, run it again to go on (--link sends with a link from upload_link)

Which workspace
  In the folder of a workspace, that workspace, with the key of banto, the AI. --owner uses the owner's key.
  After deploy, that is the one online. --here uses the one that stayed on this computer.
  Elsewhere, a workspace you logged in to:
    banto login workspace.example.com     gives a link a person says yes on; no key is copied
    banto login workspace.example.com --wait   returns as soon as they have
    banto logout [workspace.example.com]  ends it
  --workspace <url> chooses one, also inside a folder.
  For programs without a person: BANTO_URL and BANTO_KEY.
Values
  field=value, field:=JSON, @file reads a file`;

interface Parsed {
  words: string[];
  flags: Record<string, string | true>;
  pairs: [string, string | { json: unknown }][];
}

/** Flags without a value. Any other --name takes the next word. */
const SWITCHES = new Set(["owner", "preview", "help", "guide", "html", "disabled", "approve", "trust-proxy", "force", "temporary", "look", "yes", "back", "here", "skip", "clear", "hooks", "leave-changed", "leaveChanged", "unused", "largest"]);

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { words: [], flags: {}, pairs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const long = /^--([a-zA-Z][\w-]*)(?::?=([\s\S]*))?$/.exec(arg);
    if (long || arg === "-m" || arg === "-h") {
      const name = arg === "-m" ? "reason" : arg === "-h" ? "help" : long![1]!;
      if (long?.[2] !== undefined) out.flags[name] = long[2];
      // asks takes a number of seconds here, login takes nothing.
      // For save_shortcut, html is what it shows.
      else if ((SWITCHES.has(name) && STANDARD.find((o) => o.name === (out.words[0] ?? "").replace(/-/g, "_"))?.input[name]?.type !== "string") || (name === "wait" && !/^\d+$/.test(argv[i + 1] ?? ""))) {
        // --hooks true is how some write it. false is as if it were not there.
        const said = /^(true|false)$/.test(argv[i + 1] ?? "") ? argv[++i] : "true";
        if (said === "true") out.flags[name] = true;
      }
      else if (argv[i + 1] === undefined) fail("invalid", `${arg} needs a value`);
      else out.flags[name] = argv[++i]!;
      continue;
    }
    const pair = /^([A-Za-z_]\w*)(:?=)([\s\S]*)$/.exec(arg);
    if (pair) out.pairs.push([pair[1]!, pair[2] === ":=" ? { json: parseJson(pair[3]!, pair[1]!) } : content(pair[3]!)]);
    else out.words.push(arg);
  }
  return out;
}

/** Splits at commas, but not inside brackets or quotes: year(add(day, -3, 'months')) is one. */
function split(value: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const [token] of value.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[\s\S]/g)) {
    if (/^[([{]$/.test(token)) depth++;
    else if (/^[)\]}]$/.test(token)) depth--;
    if (token === "," && depth <= 0) parts.push("");
    else parts[parts.length - 1] += token;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

const content = (value: string) => (value.startsWith("@") && existsSync(value.slice(1)) ? readFileSync(value.slice(1), "utf8") : value);
function parseJson(value: string, name: string): unknown {
  try {
    return JSON.parse(content(value));
  } catch {
    if (/^@./.test(value) && !existsSync(value.slice(1))) return fail("not_found", `There is no file ${value.slice(1)}`);
    return fail("invalid", `${name} must be JSON`);
  }
}

/** Turns a word into a value of the field's type. A shell only knows text. */
function coerce(field: Field | undefined, value: string): unknown {
  if (!field) return value;
  if (value === "") return null;
  if ("multiple" in field && field.multiple) return value.startsWith("[") ? parseJson(value, "The value") : value.split(",").map((v) => v.trim());
  switch (field.type) {
    case "number":
      return Number.isNaN(Number(value)) ? value : Number(value);
    case "boolean":
      return value === "true" ? true : value === "false" ? false : value;
    case "list":
    case "json":
      return parseJson(value, "The value");
    default:
      return value;
  }
}

type Request_ = (path: string, init?: RequestInit) => Promise<Response>;

/** The version of the workspace this command spoke to. */
let theirs: string | null = null;
const far = (url: string, key: string): Request_ => async (path, init) => {
  const response = await fetch(url + path, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${key}` } });
  theirs = response.headers.get("Banto-Version") ?? theirs;
  return response;
};

/** Tells Claude Code about the workspace of a folder. Other servers named there stay. Answers whether it is ours to write. */
function tellAi(folder: string, server: Data): boolean {
  const path = join(folder, ".mcp.json");
  let all: { mcpServers?: Record<string, Data> } = {};
  try {
    if (existsSync(path)) all = JSON.parse(readFileSync(path, "utf8")) as typeof all;
  } catch {
    return false;
  }
  all.mcpServers = { ...all.mcpServers, banto: server };
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`);
  return true;
}

/** A workspace here and a workspace far away are both used through HTTP, so both go through the same checks. */
function connect(folder: string, owner: boolean, workspace?: string, here = false): { request: Request_; key: string; close: () => void; url: string; local?: LocalWorkspace; owner?: Request_ } {
  const { BANTO_URL, BANTO_KEY, BANTO_OWNER_KEY } = process.env;
  const named = workspace ?? BANTO_URL;
  const url = named ? workspaceUrl(named) : null;
  const given = BANTO_URL && url === workspaceUrl(BANTO_URL) ? (owner ? (BANTO_OWNER_KEY ?? BANTO_KEY) : BANTO_KEY) : undefined;
  if (url || !hasLocal(folder)) {
    const known = given ? { url: url!, key: given } : loggedIn(url);
    if (known && owner && !given) fail("forbidden", "A login acts as an AI, never as the owner", "To decide on a request, the person opens its link.");
    if (known) return { ...known, close: () => {}, request: far(known.url, known.key) };
    if (url) fail("unauthorized", `Not logged in to ${url}`, `Run: ${BANTO} login ${url}`);
  }
  const online = here ? null : onlineAt(folder);
  if (online) {
    const key = online.keys[owner ? "owner" : "banto"];
    return { url: online.url, key, close: () => {}, request: far(online.url, key) };
  }
  const local = openLocal(folder);
  const own = localKeys(folder)[owner ? "owner" : "banto"];
  const as = (key: string): Request_ => (path, init) =>
    handle(new Request(LOCAL + path, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${key}` } }), local);
  return { url: LOCAL, key: own, close: local.close, local, request: as(own), owner: as(localKeys(folder).owner) };
}

/** fetch adds the length by itself, but a request answered inside this process has to carry it. */
const sized = (body: Uint8Array): RequestInit => ({ body: body as BodyInit, headers: { "Content-Length": String(body.byteLength) } });

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".heic": "image/heic", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".zip": "application/zip",
};

/** Sends one file, reading only one part at a time. Running it again after it stopped sends what is missing. */
async function sendFile(request: Request_, path: string, name = basename(path), as?: string): Promise<Data> {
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

async function api(request: Request_, op: string, input: Data): Promise<Data> {
  // POST /api/files is where a file is sent.
  const response = op === "files"
    ? await request(`/api/files?${new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)]))}`)
    : await request(`/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const body = (await response.json()) as Data;
  if (body.error) {
    const e = body.error as { code: "invalid"; message: string; hint?: string; details?: unknown };
    const theirs = response.headers.get("Banto-Version");
    // Most of the time this is not the reason, so it comes after the hint.
    const apart = theirs === VERSION ? "" : `The workspace runs Banto ${theirs ?? "before 0.2.0"} and this command line is ${VERSION}. If something is unknown to one of them, that is why.`;
    fail(e.code, e.message, [e.hint, apart].filter(Boolean).join(" ") || undefined, e.details);
  }
  return body;
}

async function exportTo(request: Request_, path: string, contents = true): Promise<{ files: number; lost: string[] }> {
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
async function importFrom(request: Request_, path: string, again = false): Promise<Data> {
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

const print = (value: unknown) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));

async function main(argv: string[]) {
  const { words, flags, pairs } = parseArgs(argv);
  const [command, ...rest] = words;
  const folder = resolve(typeof flags.dir === "string" ? flags.dir : ".");
  const at = typeof flags.workspace === "string" ? flags.workspace : undefined;
  const here = flags.here === true;
  const topic = command === "help" ? rest[0] : command;
  const about = flags.help || command === "help" ? STANDARD.find((o) => o.name === topic?.replace(/-/g, "_")) : undefined;
  if (about) return print(`banto ${about.name} ${about.args?.map((a) => `<${a}>`).join(" ") ?? ""}\n\n${about.description}\n\n${Object.entries(about.input).map(([n, s]) => `  --${n.padEnd(12)} ${s.description ?? s.type}${about.required.includes(n) ? " (required)" : ""}`).join("\n")}`);
  if (command === "version") return print(VERSION);
  if (!command || (!topic && (command === "help" || flags.help)) || ((command === "help" || flags.help) && HELP.includes(`banto ${topic} `))) return print(HELP);

  if (command === "init") {
    const target = resolve(rest[0] ?? ".");
    const preset = typeof flags.preset === "string" ? flags.preset : null;
    if (preset && !/^[a-z]+$/.test(preset)) fail("invalid", "The name of the preset is not right");
    const lang = typeof flags.lang === "string" ? flags.lang : /^ja/i.test(process.env.LC_ALL || process.env.LANG || "") ? "ja" : "en";
    if (!["en", "ja"].includes(lang)) fail("invalid", "Presets come in en and ja");
    const file = preset ? join(PRESETS, lang === "en" ? "" : lang, `${preset}.json`) : null;
    if (file && !existsSync(file)) fail("not_found", `There is no preset "${preset}"`);
    mkdirSync(target, { recursive: true });
    const local = openLocal(target, true);
    if (!local.created) fail("refused", "There is already a workspace in this folder");
    const keys = localKeys(target);
    local.close();
    if (file) {
      const workspace = connect(target, true);
      await api(workspace.request, "apply", { blueprint: JSON.parse(readFileSync(file, "utf8")), reason: `Preset ${preset}` });
      workspace.close();
    }
    const told = tellAi(target, NAMED ? { command: "npx", args: ["-y", "banto", "mcp"] } : { command: process.execPath, args: [SELF, "mcp"] });
    const where = target === process.cwd() ? "" : ` --dir ${target}`;
    return print(`Your workspace is open: ${target}

  Claude Code         ${told ? `${where ? `cd ${rest[0]} && ` : ""}claude (it finds the workspace through .mcp.json)` : "claude mcp add banto, with the command below"}
  Any other AI        ${BANTO} mcp${where} (tools over stdio)
  Register a device   http://localhost:8787/join#${keys.invite}
                      (open it while an AI is connected, or while this runs: ${BANTO} serve${where})
  Put it online       ${BANTO} deploy${where}
  All commands        ${BANTO} help

There is no admin screen. Ask the AI you connect.
Once a device is registered, you answer the AI's confirmations by unlocking it. Only what you asked to confirm, and what cannot be undone, needs that. The link works once, within 3 days.
The keys of the owner and banto are in .banto/keys.json (git ignores it).`);
  }

  if (command === "login") {
    const done = await login(workspaceUrl(rest[0] ?? fail("invalid", "The URL of the workspace is needed")), BANTO, print, flags.wait === true);
    if (!done) process.exitCode = 2;
    return done ? print(done) : undefined;
  }
  if (command === "logout") {
    const known = workspacesKnown();
    if (!rest[0] && known.length !== 1) return known.length ? fail("invalid", "Say which workspace", known.join(", ")) : print("Not logged in to any workspace");
    return print(await logout(workspaceUrl(rest[0] ?? known[0]!)));
  }

  if (command === "upgrade")
    return print(await upgrade(folder, {
      self: BANTO, look: flags.look === true, yes: flags.yes === true, ...(typeof flags.to === "string" ? { to: flags.to } : {}),
      ja: /^ja/i.test(process.env.LC_ALL || process.env.LANG || ""),
    }));

  if (command === "rewind") {
    const [to, name, url] = [flags.to, flags.name, flags.url].map((v) => (typeof v === "string" ? v : undefined));
    const base = [BANTO, "rewind", ...(name ? ["--name", name] : []), ...(url ? ["--url", url] : []), ...(typeof flags.dir === "string" ? ["--dir", folder] : [])].join(" ");
    return print(await rewind(folder, { back: flags.back === true, yes: flags.yes === true, base, ...(to ? { to } : {}), ...(name ? { name } : {}), ...(url ? { url } : {}) }));
  }

  if (command === "deploy") {
    if (process.env.BANTO_URL || !hasLocal(folder)) fail("invalid", "deploy starts from the workspace in a folder", "Go to that folder and leave out BANTO_URL.");
    const workspace = connect(folder, true, undefined, true);
    try {
      const { revision } = (await api(workspace.request, "blueprint", {})) as { revision: number };
      const temporary = flags.temporary === true;
      let lost: string[] = [];
      const out = await deploy(folder, {
        ...(typeof flags.name === "string" ? { name: flags.name } : {}), temporary, full: revision > 0,
        move: async (url, key, files) => {
          const path = join(folder, ".banto", "moving.json");
          try {
            lost = (await exportTo(workspace.request, path, files)).lost;
            await importFrom(far(url, key), path, true);
          } finally {
            rmSync(path, { force: true });
          }
        },
      });
      const told = out.keys && !temporary && tellAi(folder, { type: "http", url: `${out.url}/mcp` });
      return print(`${out.keys ? "Your workspace is online" : "Your workspace is up to date"}: ${out.url}
${out.keys ? `
  Register a device   ${out.keys.join}
  Connect an AI       ${out.url}/mcp (claude.ai, ChatGPT and others take this as a connector)${told ? `
  Claude Code         claude, in this folder. .mcp.json now points to the workspace online` : ""}

Register your phone first. The link works once, within 3 days, and then unlocking the phone is all you need.
The keys are in .banto/${temporary ? "cloudflare-trial" : "cloudflare"}/place.json, in case you lose the device.` : ""}${out.moved ? `
Everything in the workspace on this computer was copied. From now on use the one online: changes in one do not reach the other.` : ""}${out.files ? "" : `
Files cannot be sent yet. ${temporary ? "A workspace without an account has no place for them." : "Turn on R2 in the Cloudflare dashboard, or set up another store (docs/files.md), and run banto deploy again."}`}${lost.length ? `
Files whose content is missing: ${lost.join(", ")}` : ""}${temporary ? `
This one goes away after an hour, unless you keep it with the claim link above.` : ""}`);
    } finally {
      workspace.close();
    }
  }

  if (command === "serve" || command === "dev") {
    const local = openLocal(folder);
    const { url } = await serve(local, {
      port: Number(flags.port ?? process.env.PORT ?? 8787),
      ...(typeof flags.host === "string" ? { host: flags.host } : {}),
      ...(typeof flags["public-url"] === "string" ? { publicUrl: flags["public-url"].replace(/\/$/, "") } : {}),
      trustProxy: flags["trust-proxy"] === true,
    });
    return print(`"${local.workspace.blueprint.name}" is open

  API     ${url}/api/describe
  MCP     ${url}/mcp

Ctrl+C stops it`);
  }

  if (command === "mcp") {
    const remote = at || process.env.BANTO_URL || !hasLocal(folder) || (onlineAt(folder) && !here) ? connect(folder, false, at) : null;
    const local = remote ? null : openLocal(folder);
    // The person at this computer started it, so it is the owner's AI. Each start is a connection of its own.
    const actor = local ? { ...local.workspace.people.authenticate(localKeys(folder).owner).actor, connection: newId("conn") } : null;
    // Also serve the pages, so that confirmations can be opened. If a server already runs, leave it to that one.
    const port = Number(flags.port ?? process.env.PORT ?? 8787);
    const window = local ? await serve(local, { port }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EADDRINUSE") throw e;
      return null;
    }) : null;
    if (local) local.workspace.base = `http://localhost:${port}`;
    let session: string | null = null;
    let followed: string | null = null;
    let following: Promise<void> | undefined;
    // Standard output carries the protocol, so logs go to standard error.
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line.trim()) continue;
      let message: Data;
      try {
        message = JSON.parse(line) as Data;
      } catch {
        console.log(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        continue;
      }
      const answer = async () => {
        try {
          let body: unknown;
          if (local) {
            const reply = await handleMcp(local.workspace, actor!, message, { base: `http://localhost:${port}`, session });
            session = reply.session ?? session;
            body = reply.body;
          }
          else {
            const params = (message.params ?? {}) as Data;
            const version = ((params._meta ?? {}) as Data)["io.modelcontextprotocol/protocolVersion"];
            const response = await remote!.request("/mcp", {
              method: "POST",
              headers: {
                "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Method": String(message.method),
                ...(version ? { "MCP-Protocol-Version": String(version) } : {}), ...(session ? { "Mcp-Session-Id": session } : {}), ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
              },
              body: line,
            });
            session = response.headers.get("Mcp-Session-Id") ?? session;
            // This one goes on as it is. The next start finds the newer files.
            if (theirs !== followed) following = follow((followed = theirs), BANTO);
            const text = await response.text();
            body = text ? JSON.parse(text) : null;
          }
          if (body) console.log(JSON.stringify(body));
        } catch (e) {
          console.error(e);
          if (message.id != null) console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Cannot reach Banto" } }));
        }
      };
      // Keep answering while one call waits for a person.
      const { name, arguments: input } = (message.params ?? {}) as Data;
      const done = answer();
      if (!waits(name, input)) await done;
    }
    await window?.stop();
    await following;
    return local?.close();
  }

  const workspace = connect(folder, flags.owner === true, at, here);
  try {
    if (command === "help" || flags.help) {
      const { actions } = (await api(workspace.request, "describe", {})) as { actions: Record<string, { label?: string; description?: string; on?: string; input?: Record<string, Field & { required?: boolean }>; requires?: string[] }> };
      const action = actions[topic!] ?? fail("not_found", `There is no command or action "${topic}"`, `Actions here: ${Object.keys(actions).join(", ") || "none"}. All commands: ${BANTO} help`);
      const about = [action.label, action.description].filter(Boolean).join(": ");
      const lines = Object.entries(action.input ?? {}).map(([n, f]) => `  ${`${n}=`.padEnd(14)} ${[f.label, f.type === "select" ? f.options.join(" | ") : f.type === "ref" ? `id of ${f.to}` : f.type, f.required ? "required" : "", f.default === undefined ? "" : `default ${JSON.stringify(f.default)}`].filter(Boolean).join(", ")}`);
      return print([`banto ${topic}${action.on ? ` <id of ${action.on}>` : ""}${lines.length ? " name=value …" : ""}`, about, lines.join("\n"), action.requires?.length ? `Refused when:\n${action.requires.map((r) => `  ${r}`).join("\n")}` : "", "--preview tries it, -m gives a reason"].filter(Boolean).join("\n\n"));
    }
    if (command === "upload") {
      const path = rest[0] ?? fail("invalid", "A file name is needed");
      const link = typeof flags.link === "string" ? new URL(flags.link) : null;
      const send: Request_ = link ? (to, init) => fetch(link.origin + to, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${link.hash.slice(1)}` } }) : workspace.request;
      return print(await sendFile(send, path));
    }
    if (command === "open") {
      const keys = await api(workspace.request, "open", {});
      return print({ ...keys, message: "Shown only now. Open join on your phone to answer the AI's confirmations there. owner is your own key, to keep in case you lose the device. banto is the key for an AI or a program." });
    }
    if (command === "wait") {
      const id = rest[0] ?? fail("invalid", "The id of the request is needed", "It is in asked.id of the answer, and in asks.");
      // The page of a workspace on this computer has to be there while the person decides.
      const window = workspace.local ? await serve(workspace.local, { port: 8787 }).catch(() => null) : null;
      const until = Date.now() + WAIT;
      let ask: Data;
      try {
        do ask = ((await api(workspace.request, "asks", { id, wait: Math.max(1, Math.min(WAIT_MAX, Math.ceil((until - Date.now()) / 1000))) })) as { asks: Data[] }).asks[0]!;
        while (ask.state === "waiting" && Date.now() < until);
        // An import begins with the yes. What comes next counts on all of its rows.
        const begun = (ask.result as Data | undefined)?.import;
        if (ask.state === "approved" && begun)
          do ask.result = await api(workspace.request, "import_status", { id: begun, wait: WAIT_MAX });
          while (ON_THE_WAY.includes(String((ask.result as Data).state)) && Date.now() < until);
      } finally {
        await window?.stop();
      }
      process.exitCode = ask.state === "approved" ? 0 : ask.state === "waiting" ? 2 : 1;
      return print({ id, state: ask.state, ...(ask.note ? { note: ask.note } : {}), ...(ask.result ? { result: ask.result } : {}),
        message: ask.state === "approved" && ON_THE_WAY.includes(String((ask.result as Data | undefined)?.state)) ? "It is approved and still runs. Call import_status to hear how it ends." : ask.state === "approved" ? "It has run. Go on with the work." : ask.state === "waiting" ? "Nobody has decided yet. The link still works. Run it again." : "Nothing changed." });
    }
    if (command === "export") {
      const path = rest[0] ?? "banto-export.json";
      if (!flags.owner && !process.env.BANTO_KEY) fail("forbidden", "An export holds everything, so it takes the key of the owner", "Add --owner in the folder of the workspace, when the person asked for the export.");
      const { files, lost } = await exportTo(workspace.request, path);
      return print(`Exported to ${path}.${files ? ` It has the content of ${files} files.` : ""}${lost.length ? `\nFiles whose content is missing: ${lost.join(", ")}` : ""}`);
    }
    if (command === "import") return print(await importFrom(workspace.request, rest[0] ?? fail("invalid", "A file name is needed")));

    if (command === "draw") {
      const [page = "/", about = ""] = rest;
      const response = page.startsWith("/") ? await workspace.request(page, { headers: { "Cache-Control": "no-cache" } }) : await workspace.request(`/draw${about && `/${about.replace(/^\//, "")}`}`, { method: "POST", body: page.startsWith("@") ? readFileSync(page.slice(1), "utf8") : page });
      const text = await response.text();
      if (!response.ok) process.exitCode = 1;
      if (response.status === 404 && !page.startsWith("/")) return print(text);
      return typeof flags.out === "string" ? (writeFileSync(flags.out, text), print(`${response.status} ${flags.out}`)) : print(text);
    }

    if (command === "read-csv" || command === "import-csv") {
      const path = rest[0];
      // A file on this computer goes in first. The rows never pass through the AI.
      if (path && !/^file_\w+$/.test(path)) rest[0] = ((await sendFile(workspace.request, existsSync(path) ? path : fail("not_found", `There is no file ${path}`), undefined, "text/csv")).file as { id: string }).id;
    }
    const out = command === "export-csv" ? flags.out : undefined;
    delete flags.out;

    const deciding = flags.owner === true || !!process.env.BANTO_KEY;
    if (command === "approve" && !deciding) fail("forbidden", "Only a person can approve", "Show them the link of the request, then run banto wait with its id.");
    const sugar = (command === "approve" || command === "decline") && deciding;
    // An AI cannot decline for a person. What it asked for itself, it takes back.
    const name = sugar ? "decide" : command === "decline" ? "withdraw" : command.replace(/-/g, "_");
    const op = STANDARD.find((o) => o.name === name);
    const input: Data = sugar ? { approve: command === "approve" } : {};
    if ((name === "apply" || name === "plan") && rest[0]) input.blueprint = parseJson(`@${rest.shift()}`, "The blueprint");
    // A note about a record takes the place of the record first, as get and update do.
    const args = name === "note" && rest.length === 2 ? ["collection", "id"] : (op?.args ?? ["id"]);
    args.forEach((key, i) => {
      if (rest[i] !== undefined) input[key] = ["integer", "number"].includes(String(op?.input[key]?.type)) ? Number(rest[i]) : content(rest[i]!);
    });
    if (name === "update" && !Object.hasOwn(flags, "version") && pairs.some(([k]) => k === "version")) fail("invalid", "version is not a field", "Write --version 3 to change only what you read as version 3.");
    if (rest.length > args.length) fail("invalid", `"${rest.at(-1)}" is left over`, "Write fields as name=value.");
    for (const [key, value] of Object.entries(flags)) {
      if (["owner", "dir", "workspace", "here"].includes(key)) continue;
      const camel = key.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
      const type = op?.input[camel]?.type ?? (["preview"].includes(camel) ? "boolean" : camel === "version" ? "integer" : "string");
      input[camel] =
        value === true || type === "boolean" ? value === true || value === "true"
        : type === "integer" || type === "number" ? Number(value)
        : type === "object" || (type === "array" && /^[[@]/.test(value)) ? parseJson(value, key)
        : type === "array" ? split(value) : content(value);
    }
    if (pairs.length) {
      const inData = name === "create" || name === "update";
      const info = inData || !op ? ((await api(workspace.request, "describe", {})) as { collections: Record<string, { fields: Record<string, Field> }>; actions: Record<string, { input?: Record<string, Field> }> }) : null;
      const fields = inData ? info?.collections[String(input.collection)]?.fields : info?.actions[name]?.input;
      // records:=@file is not a field, unless the collection has one of that name.
      const many = inData && !fields?.records ? pairs.findIndex(([k]) => k === "records") : -1;
      if (many >= 0) {
        const [[k, v]] = pairs.splice(many, 1) as [Parsed["pairs"][number]];
        input.records = typeof v === "string" ? parseJson(v, k) : v.json;
      }
      const values = Object.fromEntries(pairs.map(([k, v]) => [k, typeof v === "string" ? coerce(fields?.[k], v) : v.json]));
      if (inData && pairs.length) input.data = { ...(input.data as Data | undefined), ...values };
      else if (!inData) Object.assign(input, values);
    }
    let result = await api(workspace.request, name, input);
    // It goes on by itself where the workspace runs all the time. Here it needs this process.
    while (typeof result.import === "string" && ["checking", "running", "taking back", "undoing"].includes(String(result.state))) {
      if (result.done && process.stderr.isTTY) process.stderr.write(`\r${String(result.state)} ${String(result.done)} / ${String(result.rows)}   `);
      result = await api(workspace.request, "import_status", { id: result.import, wait: 5 });
    }
    if (["misfits", "failed", "declined", "withdrawn"].includes(String(result.state)) && result.import) process.exitCode = 1;
    if (typeof out === "string" && typeof result.url === "string") {
      const { pathname } = new URL(result.url);
      const response = await workspace.request(pathname);
      if (!response.ok) throw Object.assign(new Error(), { body: await response.json() });
      await pipeline(Readable.fromWeb(response.body as unknown as NodeStream), createWriteStream(out));
      return print({ saved: out, ...(result.rows === undefined ? {} : { rows: result.rows }), headings: result.headings });
    }
    const unknown = workspace.local && result.asked && !workspace.local.workspace.people.hasPasskeys("localhost");
    if (unknown) {
      // Nobody could answer yet. One link does both: register this computer, then decide. It takes the place of the usual one.
      const { url } = await api(workspace.owner!, "invite", { member: "owner" }) as { url: string };
      const asked = result.asked as Data;
      if (name === "invite" && input.member === "owner") {
        // The link that would register a device to approve the invitation is already the invitation.
        await api(workspace.request, "withdraw", { id: asked.id });
        return print({ url, member: "owner", message: "No device is registered yet. This link registers the first one. It works once, within 3 days." });
      }
      asked.url = url.replace("/join#", `/join?next=/ask/${String(asked.id)}#`);
    }
    print(typeof result.guide === "string" ? result.guide : result);
    if (unknown) console.error("No device is registered yet. The link in asked.url registers this computer and goes on to the request.");
    if (result.asked) {
      // Nothing happened yet, so whoever chains commands must not go on.
      process.exitCode = 2;
      if ((result.asked as Data).yourPersonCanDecide === false) return void console.error("Someone else decides this. Tell the person for whom it waits. There is nothing to wait for here.");
      console.error(`Show the person the link, then run this at once. It returns when they decide, so do not ask them to tell you:\n  ${BANTO} wait ${(result.asked as Data).id}${workspace.local ? ` --dir ${folder}` : ` --workspace ${workspace.url}`}${workspace.local && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(String((result.asked as Data).url)) ? "\nThe link opens on this computer, while that command runs." : ""}`);
    }
  } finally {
    workspace.close();
  }
}

main(process.argv.slice(2).map((word, i) => (!i && word === "--version" ? "version" : word))).catch((e: unknown) => {
  const body = e instanceof BantoError ? e.toJSON() : (e as { body?: unknown }).body ?? { error: { code: "internal", message: e instanceof Error ? e.message : String(e) } };
  console.error(JSON.stringify(body, null, 2));
  process.exitCode = 1;
}).then(() => follow(theirs, BANTO));
