#!/usr/bin/env node
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { BantoError, fail } from "./errors.ts";
import { handle } from "./http.ts";
import { newId } from "./ids.ts";
import { handleMcp } from "./mcp.ts";
import { localKeys, openLocal, serve } from "./node.ts";
import { STANDARD, waits } from "./ops.ts";
import type { Data, Field } from "./types.ts";

const PRESETS = fileURLToPath(new URL("../blueprints/", import.meta.url));

const HELP = `banto（番頭） AI に任せ、人が決める業務バックエンド

はじめる
  banto init [フォルダ] [--preset booking|stock|approval|news]   店を作る
  banto serve [--port 8787]                                      動かす
  banto mcp                                                      AI の道具として動かす（stdio）

使う
  banto describe [コレクション]
  banto find bookings --where "state == 'confirmed'" --sort -createdAt
  banto create bookings name=山田 seats=2 -m "電話で受付"
  banto update bookings <id> note=窓側 --preview
  banto <設計図に書いた操作> <id> refund=3000
  banto summarize bookings --group "month(createdAt)" --measures '{"人数":"sum(seats)"}'

人が決める（持ち主の鍵を使う）
  banto asks                     承認待ちの一覧
  banto approve <id> --owner     認める
  banto decline <id> --owner     断る

店の形を変える
  banto blueprint --guide        設計図の書き方
  banto plan 設計図.json         変更点を見る
  banto apply 設計図.json        変える（--patch '{…}' で差分だけ送れる）

記録
  banto journal [コレクション] [id]
  banto undo <tx>

ほかの操作: ${STANDARD.map((o) => o.name).filter((n) => !/^(describe|find|create|update|summarize|asks|decide|blueprint|plan|apply|journal|undo|load|dump)$/.test(n)).join(", ")}
引っ越し: banto export 店.json --owner / banto import 店.json --owner
ファイル: banto upload 写真.jpg

つなぎ先
  いるフォルダの店を、番頭（AI）の鍵で直接開きます。--owner で持ち主の鍵を使います。
  BANTO_URL と BANTO_KEY があれば、その URL の店につなぎます。
値の書き方
  項目=値、項目:=JSON、@ファイル名 で中身を読む`;

interface Parsed {
  words: string[];
  flags: Record<string, string | true>;
  pairs: [string, string | { json: unknown }][];
}

/** 値を取らない印。ここにない --名前 は、次の語を値として読む。 */
const SWITCHES = new Set(["owner", "preview", "help", "guide", "html", "disabled", "approve", "trust-proxy", "force"]);

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { words: [], flags: {}, pairs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const long = /^--([a-zA-Z][\w-]*)(?:=([\s\S]*))?$/.exec(arg);
    if (long || arg === "-m" || arg === "-h") {
      const name = arg === "-m" ? "reason" : arg === "-h" ? "help" : long![1]!;
      if (long?.[2] !== undefined) out.flags[name] = long[2];
      else if (SWITCHES.has(name)) out.flags[name] = true;
      else if (argv[i + 1] === undefined) fail("invalid", `${arg} には値が必要です`);
      else out.flags[name] = argv[++i]!;
      continue;
    }
    const pair = /^([A-Za-z_]\w*)(:?=)([\s\S]*)$/.exec(arg);
    if (pair) out.pairs.push([pair[1]!, pair[2] === ":=" ? { json: parseJson(pair[3]!, pair[1]!) } : content(pair[3]!)]);
    else out.words.push(arg);
  }
  return out;
}

const content = (value: string) => (value.startsWith("@") && existsSync(value.slice(1)) ? readFileSync(value.slice(1), "utf8") : value);
function parseJson(value: string, name: string): unknown {
  try {
    return JSON.parse(content(value));
  } catch {
    return fail("invalid", `${name} は JSON で書いてください`);
  }
}

/** 語を、設計図の型に合わせた値にする。シェルから来るものは、すべて文字列なので。 */
function coerce(field: Field | undefined, value: string): unknown {
  if (!field) return value;
  if (value === "") return null;
  if ("multiple" in field && field.multiple) return value.startsWith("[") ? parseJson(value, "値") : value.split(",").map((v) => v.trim());
  switch (field.type) {
    case "number":
      return Number.isNaN(Number(value)) ? value : Number(value);
    case "boolean":
      return value === "true" ? true : value === "false" ? false : value;
    case "list":
    case "json":
      return parseJson(value, "値");
    default:
      return value;
  }
}

type Request_ = (path: string, init?: RequestInit) => Promise<Response>;

/** 手元の店も、離れた店も、同じ HTTP の窓口を通して使う。通る検査に差が出ない。 */
function connect(folder: string, owner: boolean): { request: Request_; key: string; close: () => void; url: string } {
  const url = process.env.BANTO_URL?.replace(/\/$/, "");
  const key = owner ? (process.env.BANTO_OWNER_KEY ?? process.env.BANTO_KEY) : process.env.BANTO_KEY;
  if (url) {
    if (!key) fail("unauthorized", "BANTO_KEY がありません");
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) fail("invalid", "鍵が盗み見られないよう、https の URL を使ってください");
    return {
      url, key: key!, close: () => {},
      request: (path, init) => fetch(url + path, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${key}` } }),
    };
  }
  const local = openLocal(folder);
  const own = localKeys(folder)[owner ? "owner" : "banto"];
  return {
    url: "http://localhost:8787", key: own, close: local.close,
    request: (path, init) =>
      handle(new Request(`http://localhost:8787${path}`, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${own}` } }), local),
  };
}

async function api(request: Request_, op: string, input: Data): Promise<Data> {
  const response = await request(`/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const body = (await response.json()) as Data;
  if (body.error) {
    const e = body.error as { code: "invalid"; message: string; hint?: string; details?: unknown };
    fail(e.code, e.message, e.hint, e.details);
  }
  return body;
}

const print = (value: unknown) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));

async function main(argv: string[]) {
  const { words, flags, pairs } = parseArgs(argv);
  const [command, ...rest] = words;
  const folder = resolve(typeof flags.dir === "string" ? flags.dir : ".");
  if (!command || command === "help" || flags.help) return print(HELP);

  if (command === "init") {
    const target = resolve(rest[0] ?? ".");
    const preset = typeof flags.preset === "string" ? flags.preset : null;
    if (preset && !/^[a-z]+$/.test(preset)) fail("invalid", "preset の名前が正しくありません");
    const file = preset ? join(PRESETS, `${preset}.json`) : null;
    if (file && !existsSync(file)) fail("not_found", `ひな形「${preset}」はありません`);
    mkdirSync(target, { recursive: true });
    const local = openLocal(target, true);
    if (!local.created) fail("refused", "このフォルダには、もう店があります");
    const keys = localKeys(target);
    local.close();
    if (file) {
      const shop = connect(target, true);
      await api(shop.request, "apply", { blueprint: JSON.parse(readFileSync(file, "utf8")), reason: `ひな形 ${preset}` });
      shop.close();
    }
    return print(`店を開きました: ${target}

  動かす            banto serve${target === process.cwd() ? "" : ` --dir ${rest[0]}`}
  AI をつなぐ       banto mcp${target === process.cwd() ? "" : ` --dir ${rest[0]}`}（つなぐ間は、これだけでも動きます）
  端末を登録する    http://localhost:8787/join#${keys.invite}

管理画面はありません。つないだ AI に頼んで使います。
端末を登録しておくと、AI が確認を求めたときに、指紋などで答えられます。登録のリンクは 3 日のうちに 1 度だけ使えます。
持ち主の鍵と番頭の鍵は .banto/keys.json にあります（git には入りません）。`);
  }

  if (command === "serve" || command === "dev") {
    const local = openLocal(folder);
    const { url } = await serve(local, {
      port: Number(flags.port ?? process.env.PORT ?? 8787),
      ...(typeof flags.host === "string" ? { host: flags.host } : {}),
      ...(typeof flags["public-url"] === "string" ? { publicUrl: flags["public-url"].replace(/\/$/, "") } : {}),
      trustProxy: flags["trust-proxy"] === true,
    });
    return print(`「${local.shop.blueprint.name}」を開けました

  API     ${url}/api/describe
  MCP     ${url}/mcp

止めるには Ctrl+C`);
  }

  if (command === "mcp") {
    const remote = process.env.BANTO_URL ? connect(folder, false) : null;
    const local = remote ? null : openLocal(folder);
    // 手元の人が開いた AI なので、持ち主の AI として扱う。本人の確認は、起動ごとに別に数える。
    const actor = local ? { ...local.shop.authenticate(localKeys(folder).owner).actor, connection: newId("conn") } : null;
    // 承認のページが開けるように、手元の窓口も一緒に開く。もう動いていれば、そちらに任せる。
    const port = Number(flags.port ?? process.env.PORT ?? 8787);
    const window = local ? await serve(local, { port }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EADDRINUSE") throw e;
      return null;
    }) : null;
    if (local) local.shop.base = `http://localhost:${port}`;
    // 標準出力は通信に使うので、記録は標準エラーに出す。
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
          if (local) body = (await handleMcp(local.shop, actor!, message, { base: `http://localhost:${port}` })).body;
          else {
            const params = (message.params ?? {}) as Data;
            const version = ((params._meta ?? {}) as Data)["io.modelcontextprotocol/protocolVersion"];
            const response = await remote!.request("/mcp", {
              method: "POST",
              headers: {
                "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Method": String(message.method),
                ...(version ? { "MCP-Protocol-Version": String(version) } : {}), ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
              },
              body: line,
            });
            const text = await response.text();
            body = text ? JSON.parse(text) : null;
          }
          if (body) console.log(JSON.stringify(body));
        } catch (e) {
          console.error(e);
          if (message.id != null) console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "番頭につながりません" } }));
        }
      };
      // 人が決めるのを待つ間も、次の依頼に答える。
      const { name, arguments: input } = (message.params ?? {}) as Data;
      const done = answer();
      if (!waits(name, input)) await done;
    }
    await window?.stop();
    return local?.close();
  }

  const shop = connect(folder, flags.owner === true);
  try {
    if (command === "upload") {
      const path = rest[0] ?? fail("invalid", "ファイルの名前が必要です");
      const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".pdf": "application/pdf", ".txt": "text/plain", ".csv": "text/csv", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".zip": "application/zip" };
      const response = await shop.request(`/api/files?name=${encodeURIComponent(basename(path))}`, {
        method: "POST", headers: { "Content-Type": types[extname(path).toLowerCase()] ?? "application/octet-stream" }, body: readFileSync(path),
      });
      const body = (await response.json()) as Data;
      if (body.error) throw Object.assign(new Error(), { body });
      return print(body);
    }
    if (command === "open") {
      const keys = await api(shop.request, "open", {});
      return print({ ...keys, message: "表示されるのは、いまだけです。スマホなどで join を開くと、その端末で AI からの確認に答えられます。owner は人の鍵（なくしたときの控え）、banto は AI やプログラムに渡す鍵です。" });
    }
    if (command === "export") {
      const { tables } = (await api(shop.request, "dump", {})) as { tables: string[] };
      const out: Record<string, unknown[]> = {};
      for (const table of tables) {
        out[table] = [];
        for (let offset: number | null = 0; offset !== null; ) {
          const page = (await api(shop.request, "dump", { table, offset })) as { rows: unknown[]; next: number | null };
          out[table].push(...page.rows);
          offset = page.next;
        }
      }
      // 1 行目が台帳、2 行目からはファイルが 1 つずつ。写真が多くても、全部を一度に抱えずに済む。
      const path = rest[0] ?? "banto-export.json";
      writeFileSync(path, `${JSON.stringify({ banto: 1, tables: out })}\n`, { mode: 0o600 });
      const files = (out.files as { id: string; name: string; gone: number }[]).filter((f) => !f.gone);
      const lost: string[] = [];
      for (const file of files) {
        const response = await shop.request(`/files/${file.id}`);
        if (response.ok) appendFileSync(path, `${JSON.stringify({ file: file.id, base64: Buffer.from(await response.arrayBuffer()).toString("base64") })}\n`);
        else lost.push(file.name);
      }
      return print(`${path} に書き出しました。${files.length ? `ファイル ${files.length - lost.length} 件の中身も入っています。` : ""}${lost.length ? `\n中身が見つからなかったファイル: ${lost.join("、")}` : ""}`);
    }
    if (command === "import") {
      const path = rest[0] ?? fail("invalid", "ファイルの名前が必要です");
      let loaded: Data | null = null;
      let files = 0;
      for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
        if (!line.trim()) continue;
        const part = JSON.parse(line) as { tables?: unknown; file?: string; base64?: string };
        if (part.tables) loaded = await api(shop.request, "load", { tables: part.tables });
        else if (part.file) {
          const response = await shop.request(`/api/files/${part.file}`, { method: "PUT", body: Buffer.from(part.base64 ?? "", "base64") });
          if (!response.ok) throw Object.assign(new Error(), { body: await response.json() });
          files++;
        }
      }
      return print({ ...(loaded ?? fail("invalid", "Banto の書き出しではありません")), files });
    }

    const sugar = command === "approve" || command === "decline";
    const name = sugar ? "decide" : command.replace(/-/g, "_");
    const op = STANDARD.find((o) => o.name === name);
    const input: Data = sugar ? { approve: command === "approve" } : {};
    if ((name === "apply" || name === "plan") && rest[0]) input.blueprint = parseJson(`@${rest.shift()}`, "設計図");
    (op?.args ?? ["id"]).forEach((key, i) => {
      if (rest[i] !== undefined) input[key] = rest[i];
    });
    if (rest.length > (op?.args ?? ["id"]).length) fail("invalid", `「${rest.at(-1)}」が余分です`, "項目は 名前=値 の形で書いてください。");
    for (const [key, value] of Object.entries(flags)) {
      if (["owner", "dir"].includes(key)) continue;
      const camel = key.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
      const type = op?.input[camel]?.type ?? (["preview"].includes(camel) ? "boolean" : camel === "version" ? "integer" : "string");
      input[camel] =
        value === true || type === "boolean" ? value === true || value === "true"
        : type === "integer" ? Number(value)
        : type === "object" || (type === "array" && value.startsWith("[")) ? parseJson(value, key)
        : type === "array" ? value.split(",").map((v) => v.trim()) : content(value);
    }
    if (pairs.length) {
      const inData = name === "create" || name === "update";
      const info = inData || !op ? ((await api(shop.request, "describe", {})) as { collections: Record<string, { fields: Record<string, Field> }>; actions: Record<string, { input?: Record<string, Field> }> }) : null;
      const fields = inData ? info?.collections[String(input.collection)]?.fields : info?.actions[name]?.input;
      const values = Object.fromEntries(pairs.map(([k, v]) => [k, typeof v === "string" ? coerce(fields?.[k], v) : v.json]));
      if (inData) input.data = { ...(input.data as Data | undefined), ...values };
      else Object.assign(input, values);
    }
    const result = await api(shop.request, name, input);
    print(typeof result.guide === "string" ? result.guide : result);
  } finally {
    shop.close();
  }
}

main(process.argv.slice(2)).catch((e: unknown) => {
  const body = e instanceof BantoError ? e.toJSON() : (e as { body?: unknown }).body ?? { error: { code: "internal", message: e instanceof Error ? e.message : String(e) } };
  console.error(JSON.stringify(body, null, 2));
  process.exitCode = 1;
});
