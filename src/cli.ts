#!/usr/bin/env node
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { coerce, content, parseArgs, type Parsed, parseJson, said, split } from "./args.ts";
import { api, BANTO, connect, type Connection, far, NAMED, type Request_, SELF, theirs } from "./connect.ts";
import { deploy, rewind } from "./deploy.ts";
import { BantoError, fail } from "./errors.ts";
import { login, logout, WAIT, workspacesKnown, workspaceUrl } from "./login.ts";
import { hasLocal, localKeys, openLocal, serve } from "./node.ts";
import { isAsked, STANDARD, WAIT_MAX } from "./ops.ts";
import { speak } from "./stdio.ts";
import { PLUGINS } from "./plugins.ts";
import { exportTo, importFrom, send, sendFile } from "./transfer.ts";
import type { Data, Field } from "./types.ts";
import { follow, upgrade } from "./upgrade.ts";
import { VERSION } from "./version.ts";

/** The states of an import that has not ended. */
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
  banto changes --state waiting   what is waiting

Decide as a person (with the owner's key)
  banto approve <id> --owner     approve
  banto decline <id> --owner     decline

Change the workspace
  banto blueprint --guide        how to write a blueprint
  banto plan blueprint.json      see what would change
  banto apply blueprint.json     change it (--patch '{…}' sends only what changes)

History
  banto changes [id]             what is open and what was done (--collection, --id, --by, --state)
  banto undo <id>                take one back

Other operations: ${STANDARD.map((o) => o.name).filter((n) => !/^(describe|find|create|update|summarize|changes|decide|blueprint|plan|apply|undo|load|dump)$/.test(n)).join(", ")}
Move: banto export workspace.json --owner / banto import workspace.json --owner
Website: banto draw /news/opening            what a visitor gets, as HTML (--out page.html writes it to a file)
      banto draw @page.html [news/slug/opening]    the same for a page of your own site, through /draw
CSV:  banto read-csv customers.csv customers        headings, first rows, which column could go where
      banto import-csv customers.csv customers --key code --columns '{"No.":"code","Name":"name"}' --preview
      banto export-csv customers --out customers.csv
Files: banto upload film.mp4     any size; after a stop, run it again to go on (--link sends with a link from upload_link)
${PLUGINS.flatMap((p) => Object.values(p.commands ?? {}).map((c) => c.help)).join("\n")}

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

/** What a command was called with. */
interface Call extends Parsed {
  command: string;
  rest: string[];
  folder: string;
  /** The workspace that was named, instead of the one of the folder. */
  at?: string;
  here: boolean;
}

const print = (value: unknown) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
const japanese = () => /^ja/i.test(process.env.LC_ALL || process.env.LANG || "");
const portOf = (flags: Parsed["flags"]) => Number(flags.port ?? process.env.PORT ?? 8787);
/** Only what is there. */
const given = <T extends object>(values: T) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: NonNullable<T[K]> };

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

// ---- Commands about the workspace itself ----

async function init({ rest, flags }: Call) {
  const target = resolve(rest[0] ?? ".");
  const preset = said(flags, "preset");
  if (preset && !/^[a-z]+$/.test(preset)) fail("invalid", "The name of the preset is not right");
  const lang = said(flags, "lang") ?? (japanese() ? "ja" : "en");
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

async function logIn({ rest, flags }: Call) {
  const done = await login(workspaceUrl(rest[0] ?? fail("invalid", "The URL of the workspace is needed")), BANTO, print, flags.wait === true);
  if (!done) process.exitCode = 2;
  return done ? print(done) : undefined;
}

async function logOut({ rest }: Call) {
  const known = workspacesKnown();
  if (!rest[0] && known.length !== 1) return known.length ? fail("invalid", "Say which workspace", known.join(", ")) : print("Not logged in to any workspace");
  return print(await logout(workspaceUrl(rest[0] ?? known[0]!)));
}

async function toNewest({ folder, flags }: Call) {
  return print(await upgrade(folder, {
    self: BANTO, look: flags.look === true, yes: flags.yes === true, ...given({ to: said(flags, "to") }),
    ja: japanese(),
  }));
}

async function goBack({ folder, flags }: Call) {
  const [to, name, url] = ["to", "name", "url"].map((name) => said(flags, name));
  const base = [BANTO, "rewind", ...(name ? ["--name", name] : []), ...(url ? ["--url", url] : []), ...(said(flags, "dir") ? ["--dir", folder] : [])].join(" ");
  return print(await rewind(folder, { back: flags.back === true, yes: flags.yes === true, base, ...given({ to, name, url }) }));
}

async function putOnline({ folder, flags }: Call) {
  if (process.env.BANTO_URL || !hasLocal(folder)) fail("invalid", "deploy starts from the workspace in a folder", "Go to that folder and leave out BANTO_URL.");
  const workspace = connect(folder, true, undefined, true);
  try {
    const { revision } = (await api(workspace.request, "blueprint", {})) as { revision: number };
    const temporary = flags.temporary === true;
    let lost: string[] = [];
    const out = await deploy(folder, {
      ...given({ name: said(flags, "name") }), temporary, full: revision > 0,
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

async function run({ folder, flags }: Call) {
  const local = openLocal(folder);
  const { url } = await serve(local, {
    port: portOf(flags),
    ...given({ host: said(flags, "host"), publicUrl: said(flags, "public-url")?.replace(/\/$/, "") }),
    trustProxy: flags["trust-proxy"] === true,
  });
  return print(`"${local.workspace.blueprint.name}" is open

  API     ${url}/api/describe
  MCP     ${url}/mcp

Ctrl+C stops it`);
}

/** Commands that open, move or end a workspace, or a connection to one. */
const WORKSPACE: Record<string, (call: Call) => Promise<unknown>> = {
  init, login: logIn, logout: logOut, upgrade: toNewest, rewind: goBack, deploy: putOnline, serve: run, dev: run,
  mcp: ({ folder, flags, at, here }) => speak(folder, portOf(flags), at, here),
};

// ---- Commands that use a workspace ----

/** What an action of this workspace takes. */
async function explain(topic: string, workspace: Connection) {
  const { actions } = (await api(workspace.request, "describe", {})) as { actions: Record<string, { label?: string; description?: string; on?: string; input?: Record<string, Field & { required?: boolean }>; requires?: string[] }> };
  const action = actions[topic] ?? fail("not_found", `There is no command or action "${topic}"`, `Actions here: ${Object.keys(actions).join(", ") || "none"}. All commands: ${BANTO} help`);
  const about = [action.label, action.description].filter(Boolean).join(": ");
  const lines = Object.entries(action.input ?? {}).map(([n, f]) => `  ${`${n}=`.padEnd(14)} ${[f.label, f.type === "select" ? f.options.join(" | ") : f.type === "ref" ? `id of ${f.to}` : f.type, f.required ? "required" : "", f.default === undefined ? "" : `default ${JSON.stringify(f.default)}`].filter(Boolean).join(", ")}`);
  return print([`banto ${topic}${action.on ? ` <id of ${action.on}>` : ""}${lines.length ? " name=value …" : ""}`, about, lines.join("\n"), action.requires?.length ? `Refused when:\n${action.requires.map((r) => `  ${r}`).join("\n")}` : "", "--preview tries it, -m gives a reason"].filter(Boolean).join("\n\n"));
}

async function upload({ rest, flags }: Call, workspace: Connection) {
  const path = rest[0] ?? fail("invalid", "A file name is needed");
  const address = said(flags, "link");
  const link = address ? new URL(address) : null;
  const send: Request_ = link ? (to, init) => fetch(link.origin + to, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${link.hash.slice(1)}` } }) : workspace.request;
  return print(await sendFile(send, path));
}

async function firstKeys(_: Call, workspace: Connection) {
  const keys = await api(workspace.request, "open", {});
  return print({ ...keys, message: "Shown only now. Open join on your phone to answer the AI's confirmations there. owner is your own key, to keep in case you lose the device. banto is the key for an AI or a program." });
}

async function wait({ rest }: Call, workspace: Connection) {
  const id = rest[0] ?? fail("invalid", "The id of the change is needed", "It is in change of the answer, and in banto changes.");
  // The page of a workspace on this computer has to be there while the person decides.
  const window = workspace.local ? await serve(workspace.local, { port: 8787 }).catch(() => null) : null;
  const until = Date.now() + WAIT;
  let change: Data;
  try {
    // An import begins with the yes. What comes next counts on all of its rows.
    do change = await api(workspace.request, "changes", { change: id, wait: Math.max(1, Math.min(WAIT_MAX, Math.ceil((until - Date.now()) / 1000))) });
    while (["waiting", "running"].includes(String(change.state)) && Date.now() < until);
  } finally {
    await window?.stop();
  }
  // What somebody put together is there again after a no. How this went is in last then.
  const state = String(change.last ?? change.state);
  process.exitCode = state === "waiting" ? 2 : ["done", "planned", "running"].includes(state) ? 0 : 1;
  // The page showed what it is about. Here counts how it went.
  const { names: _, records: __, steps: ___, input: ____, ...told } = change;
  return print({ ...told, change: id, state,
    message: state === "done" ? "It has run. Go on with the work." : state === "planned" ? "It is approved and runs at its time." : state === "running" ? "It is approved and still runs. Run this again to hear how it ends." : state === "waiting" ? "Nobody has decided yet. The link still works. Run it again." : "Nothing changed." });
}

async function takeOut({ rest, flags }: Call, workspace: Connection) {
  const path = rest[0] ?? "banto-export.json";
  if (!flags.owner && !process.env.BANTO_KEY) fail("forbidden", "An export holds everything, so it takes the key of the owner", "Add --owner in the folder of the workspace, when the person asked for the export.");
  const { files, lost } = await exportTo(workspace.request, path);
  return print(`Exported to ${path}.${files ? ` It has the content of ${files} files.` : ""}${lost.length ? `\nFiles whose content is missing: ${lost.join(", ")}` : ""}`);
}

async function draw({ rest, flags }: Call, workspace: Connection) {
  const out = said(flags, "out");
  const [page = "/", about = ""] = rest;
  const response = page.startsWith("/") ? await workspace.request(page, { headers: { "Cache-Control": "no-cache" } }) : await workspace.request(`/draw${about && `/${about.replace(/^\//, "")}`}`, { method: "POST", body: page.startsWith("@") ? readFileSync(page.slice(1), "utf8") : page });
  const text = await response.text();
  if (!response.ok) process.exitCode = 1;
  if (response.status === 404 && !page.startsWith("/")) return print(text);
  return out ? (writeFileSync(out, text), print(`${response.status} ${out}`)) : print(text);
}

const USE: Record<string, (call: Call, workspace: Connection) => Promise<unknown>> = {
  upload, open: firstKeys, wait, draw, export: takeOut,
  import: async ({ rest }, workspace) => print(await importFrom(workspace.request, rest[0] ?? fail("invalid", "A file name is needed"))),
};
for (const { commands = {} } of PLUGINS) for (const [name, { run }] of Object.entries(commands)) USE[name] = async (call, workspace) => {
  const { op, answer } = await run({
    words: call.rest, yes: call.flags.yes === true, local: !!workspace.local,
    ask: (name, input) => api(workspace.request, name, input), send: (file) => send(workspace.request, file),
  });
  return op ? await tell(op, {}, answer as Data, call, workspace) : print(answer);
};

/** Which operation a command means, and what goes to it: words by their place, --flags, and name=value as fields. */
async function inputOf(command: string, { rest, flags, pairs }: Call, workspace: Connection): Promise<{ name: string; input: Data }> {
  const deciding = flags.owner === true || !!process.env.BANTO_KEY;
  if (command === "approve" && !deciding) fail("forbidden", "Only a person can approve", "Show them the link of the request, then run banto wait with its id.");
  const sugar = (command === "approve" || command === "decline") && deciding;
  // An AI cannot decline for a person. What it asked for itself, it takes back.
  const name = sugar ? "decide" : command === "decline" ? "withdraw" : command.replace(/-/g, "_");
  const op = STANDARD.find((o) => o.name === name);
  const input: Data = sugar ? { approve: command === "approve" } : {};
  if ((name === "apply" || name === "plan") && rest[0]) input.blueprint = parseJson(`@${rest.shift()}`, "The blueprint");
  // A note about a record takes the place of the record first, as get and update do.
  const places = name === "note" && rest.length === 2 ? ["collection", "id"] : (op?.args ?? ["id"]);
  places.forEach((key, i) => {
    if (rest[i] !== undefined) input[key] = ["integer", "number"].includes(String(op?.input[key]?.type)) ? Number(rest[i]) : content(rest[i]!);
  });
  if (name === "update" && !Object.hasOwn(flags, "version") && pairs.some(([k]) => k === "version")) fail("invalid", "version is not a field", "Write --version 3 to change only what you read as version 3.");
  if (rest.length > places.length) fail("invalid", `"${rest.at(-1)}" is left over`, "Write fields as name=value.");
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
  return { name, input };
}

/** Any other command is an operation, or an action of the blueprint. */
async function operate(call: Call, workspace: Connection) {
  const { command, rest, flags } = call;
  if (command === "read-csv" || command === "import-csv") {
    const path = rest[0];
    // A file on this computer goes in first. The rows never pass through the AI.
    if (path && !/^file_\w+$/.test(path)) rest[0] = ((await sendFile(workspace.request, existsSync(path) ? path : fail("not_found", `There is no file ${path}`), undefined, "text/csv")).file as { id: string }).id;
  }
  const out = command === "export-csv" ? said(flags, "out") : undefined;
  delete flags.out;
  const { name, input } = await inputOf(command, call, workspace);

  let result = await api(workspace.request, name, input);
  // It goes on by itself where the workspace runs all the time. Here it needs this process.
  while (name !== "changes" && typeof result.change === "string" && result.state === "running") {
    if (result.done && process.stderr.isTTY) process.stderr.write(`\r${String(result.doing)} ${String(result.done)} / ${String(result.rows)}   `);
    result = await api(workspace.request, "changes", { change: result.change, wait: 5 });
  }
  if (name !== "changes" && result.state === "failed") process.exitCode = 1;
  if (out && typeof result.url === "string") {
    const { pathname } = new URL(result.url);
    const response = await workspace.request(pathname);
    if (!response.ok) throw Object.assign(new Error(), { body: await response.json() });
    await pipeline(Readable.fromWeb(response.body as unknown as NodeStream), createWriteStream(out));
    return print({ saved: out, ...(result.rows === undefined ? {} : { rows: result.rows }), headings: result.headings });
  }
  return tell(name, input, result, call, workspace);
}

/** Prints what an operation answered, and says how to go on when it waits for a person. */
async function tell(name: string, input: Data, result: Data, { folder }: Call, workspace: Connection) {
  const asked = isAsked(name, result);
  const unknown = workspace.local && asked && !workspace.local.workspace.people.hasPasskeys("localhost");
  if (unknown) {
    // Nobody could answer yet. One link does both: register this computer, then decide. It takes the place of the usual one.
    const { url } = await api(workspace.owner!, "invite", { member: "owner" }) as { url: string };
    if (name === "invite" && input.member === "owner") {
      // The link that would register a device to approve the invitation is already the invitation.
      await api(workspace.request, "withdraw", { change: result.change });
      return print({ url, member: "owner", message: "No device is registered yet. This link registers the first one. It works once, within 3 days." });
    }
    result.url = url.replace("/join#", `/join?next=/ask/${String(result.change)}#`);
  }
  print(typeof result.guide === "string" ? result.guide : result);
  if (unknown) console.error("No device is registered yet. The link in url registers this computer and goes on to the request.");
  if (asked) {
    // Nothing happened yet, so whoever chains commands must not go on.
    process.exitCode = 2;
    if (result.yourPersonCanDecide === false) return void console.error("Someone else decides this. Tell the person for whom it waits. There is nothing to wait for here.");
    console.error(`Show the person the link, then run this at once. It returns when they decide, so do not ask them to tell you:\n  ${BANTO} wait ${String(result.change)}${workspace.local ? ` --dir ${folder}` : ` --workspace ${workspace.url}`}${workspace.local && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(String(result.url)) ? "\nThe link opens on this computer, while that command runs." : ""}`);
  }
}

async function main(argv: string[]) {
  const parsed = parseArgs(argv);
  const { words: [command, ...rest], flags } = parsed;
  const asked = !!flags.help || command === "help";
  const topic = command === "help" ? rest[0] : command;
  const about = asked ? STANDARD.find((o) => o.name === topic?.replace(/-/g, "_")) : undefined;
  if (about) return print(`banto ${about.name} ${about.args?.map((a) => `<${a}>`).join(" ") ?? ""}\n\n${about.description}\n\n${Object.entries(about.input).map(([n, s]) => `  --${n.padEnd(12)} ${s.description ?? s.type}${about.required.includes(n) ? " (required)" : ""}`).join("\n")}`);
  if (command === "version") return print(VERSION);
  if (!command || (asked && (!topic || HELP.includes(`banto ${topic} `)))) return print(HELP);

  const at = said(flags, "workspace");
  const call: Call = { ...parsed, command, rest, folder: resolve(said(flags, "dir") ?? "."), ...(at ? { at } : {}), here: flags.here === true };
  if (!asked && Object.hasOwn(WORKSPACE, command)) return await WORKSPACE[command]!(call);
  const workspace = connect(call.folder, flags.owner === true, at, call.here);
  try {
    if (asked) return await explain(topic!, workspace);
    return await (Object.hasOwn(USE, command) ? USE[command]! : operate)(call, workspace);
  } finally {
    workspace.close();
  }
}

main(process.argv.slice(2).map((word, i) => (!i && word === "--version" ? "version" : word))).catch((e: unknown) => {
  const body = e instanceof BantoError ? e.toJSON() : (e as { body?: unknown }).body ?? { error: { code: "internal", message: e instanceof Error ? e.message : String(e) } };
  console.error(JSON.stringify(body, null, 2));
  process.exitCode = 1;
}).then(() => follow(theirs(), BANTO));
