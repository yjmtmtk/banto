import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "./errors.ts";
import type { Data } from "./types.ts";
import { compareVersions, VERSION } from "./version.ts";

/** What is known about the workspace on Cloudflare. setup is there only until the workspace is open. */
interface Place {
  name: string;
  files: boolean;
  url?: string;
  setup?: string;
  keys?: { owner: string; banto: string; join: string };
  /** The data of this computer still has to go there. */
  moving?: boolean;
}

export interface Deployed {
  url: string;
  files: boolean;
  /** Only the first time. */
  keys?: { owner: string; banto: string; join: string };
  moved: boolean;
}

interface Options {
  name?: string;
  /** Without an account, for an hour. */
  temporary?: boolean;
  /** Copies the workspace of this computer to the new one. Not called when it was already there. */
  move: (url: string, ownerKey: string, files: boolean) => Promise<void>;
  /** Whether there is anything to copy. */
  full: boolean;
}

/** Runs wrangler, the tool of Cloudflare. It signs in by itself, in a browser, the first time. */
function wrangler(args: string[], env: Record<string, string> = {}, quiet = false): Promise<{ code: number; text: string }> {
  const own = process.env.BANTO_WRANGLER;
  const [command, first] = own ? [process.execPath, [own]] : ["npx", ["--yes", "wrangler@4"]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...first, ...args], {
      stdio: quiet ? ["ignore", "pipe", "pipe"] : ["inherit", process.stderr, process.stderr],
      env: { ...process.env, ...env },
      // npx is a script on Windows. Every argument is one of ours or a checked name.
      shell: !own && process.platform === "win32",
    });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", (part: Buffer) => (text += part));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, text }));
  });
}

/** The workspace that deploy put online from this folder, once it is open. */
export function onlineAt(folder: string): { url: string; keys: { owner: string; banto: string } } | null {
  const note = join(folder, ".banto", "cloudflare", "place.json");
  const place = existsSync(note) ? (JSON.parse(readFileSync(note, "utf8")) as Place) : null;
  return place?.url && place.keys && !place.setup && !place.moving ? { url: place.url, keys: place.keys } : null;
}

/** Which engine a workspace runs. Versions before 0.2.0 do not say. null when it does not answer as it should. */
export async function versionAt(url: string): Promise<{ version: string | null; format: number | null } | null> {
  try {
    const health = (await (await fetch(`${url}/health`, { redirect: "error", signal: AbortSignal.timeout(10_000) })).json()) as Data;
    return health.ok === true ? { version: typeof health.version === "string" ? health.version : null, format: typeof health.format === "number" ? health.format : null } : null;
  } catch {
    return null;
  }
}

const say = (text: string) => console.error(`· ${text}`);

export async function deploy(folder: string, options: Options): Promise<Deployed> {
  const { temporary = false } = options;
  const home = join(folder, ".banto", temporary ? "cloudflare-trial" : "cloudflare");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const note = join(home, "place.json");
  const known = existsSync(note) ? (JSON.parse(readFileSync(note, "utf8")) as Place) : null;
  const name = options.name ?? known?.name ?? (basename(folder).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "banto");
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(name)) fail("invalid", "name takes small letters, digits and -, up to 54");
  if (known && known.name !== name) fail("refused", `This workspace is already on Cloudflare as "${known.name}"`, `Leave out --name. For a second workspace, use another folder.`);

  if (known?.url && !process.env.BANTO_OLDER) {
    const there = await versionAt(known.url);
    if (there && compareVersions(there.version, VERSION) > 0) fail("refused", `${known.url} runs Banto ${there.version}, which is newer than this copy (${VERSION})`, "Bring this copy up to date instead: banto upgrade");
  }

  const place: Place = known ?? { name, files: false, setup: randomBytes(24).toString("base64url"), moving: options.full };
  const keep = () => writeFileSync(note, `${JSON.stringify(place, null, 2)}\n`, { mode: 0o600 });
  if (!known) {
    if (!temporary) {
      // Deploying replaces whatever has the name, so it must not belong to something else.
      say(`Looking whether the name "${name}" is free`);
      const who = await wrangler(["whoami"], {}, true);
      if (who.code || /not authenticated/i.test(who.text)) {
        if ((await wrangler(["login"])).code) fail("unauthorized", "Not signed in to Cloudflare", "Run banto deploy again, or try it for an hour without an account: banto deploy --temporary");
      }
      const taken = await wrangler(["deployments", "list", "--name", name], {}, true);
      if (!taken.code) fail("refused", `There is already a Worker called "${name}" in your Cloudflare account`, "Choose another name with --name.");
      if (!/does not exist|10007/.test(taken.text)) fail("internal", `Cloudflare did not say whether the name is free: ${taken.text.trim().slice(-400)}`);
      const bucket = await wrangler(["r2", "bucket", "create", `${name}-files`], {}, true);
      place.files = !bucket.code || /already (exists|own)|10004/i.test(bucket.text);
      if (!place.files) say("No place for files yet: R2 is not turned on in this account. Everything else works. Turn it on in the Cloudflare dashboard, or use another store (docs/files.md), and deploy again");
    }
    keep();
  } else if (!temporary && !place.files) {
    const bucket = await wrangler(["r2", "bucket", "create", `${name}-files`], {}, true);
    place.files = !bucket.code || /already (exists|own)|10004/i.test(bucket.text);
    keep();
  }

  const here = fileURLToPath(import.meta.url);
  const config = join(home, "wrangler.json");
  const secrets = join(home, "secrets.json");
  const report = join(home, "report.ndjson");
  writeFileSync(config, `${JSON.stringify({
    name,
    main: here.replace(/deploy\.(ts|js)$/, "cloudflare.$1"),
    compatibility_date: "2026-12-01",
    compatibility_flags: ["nodejs_compat"],
    workers_dev: true,
    durable_objects: { bindings: [{ name: "SHOP", class_name: "BantoShop" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["BantoShop"] }],
    ...(place.files ? { r2_buckets: [{ binding: "FILES", bucket_name: `${name}-files` }] } : {}),
  }, null, 2)}\n`);
  rmSync(report, { force: true });
  if (place.setup) writeFileSync(secrets, JSON.stringify({ BANTO_SETUP: place.setup }), { mode: 0o600 });
  say(known?.url ? "Bringing the engine up to date" : "Deploying");
  try {
    const { code } = await wrangler(["deploy", "--config", config, ...(place.setup ? ["--secrets-file", secrets] : []), ...(temporary ? ["--temporary"] : [])], { WRANGLER_OUTPUT_FILE_PATH: report });
    if (code) fail("internal", "Deploying did not work", temporary ? "What Cloudflare said is above. --temporary only works while signed out." : "What Cloudflare said is above. Running banto deploy again goes on from here.");
  } finally {
    rmSync(secrets, { force: true });
  }
  const lines = existsSync(report) ? readFileSync(report, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Data) : [];
  const target = (lines.find((l) => l.type === "deploy")?.targets as string[] | undefined)?.map((t) => /^(https?:\/\/)?([\w.-]+(?::\d+)?)(?:$|[/ ])/.exec(t)).find(Boolean);
  rmSync(report, { force: true });
  if (target) place.url = `${target[1] ?? "https://"}${target[2]}`;
  if (!place.url) fail("internal", "The workspace has no address yet", "Turn on workers.dev for this Worker in the Cloudflare dashboard, then run banto deploy again.");
  keep();

  const url = place.url!;
  let first: Place["keys"];
  if (place.setup) {
    say(`Opening the workspace at ${url}`);
    if (!place.keys) {
      place.keys = await openAt(url, place.setup);
      keep();
    }
    first = place.keys;
  }
  say("Checking that it works");
  await answers(url);
  const moved = !!place.moving;
  if (place.moving) {
    say("Copying the workspace of this computer");
    await options.move(url, place.keys!.owner, place.files);
    delete place.moving;
    keep();
  }
  if (place.setup) {
    // It opens nothing any more, but a secret that does nothing should not stay.
    if (!temporary) await wrangler(["secret", "delete", "BANTO_SETUP", "--config", config], {}, true);
    delete place.setup;
    keep();
  }
  return { url, files: place.files, moved, ...(first ? { keys: first } : {}) };
}

/** The version before may go on answering for a few seconds. */
async function answers(url: string) {
  const until = Date.now() + Number(process.env.BANTO_PATIENCE ?? 120_000);
  for (;;) {
    const there = await versionAt(url);
    if (there?.version === VERSION) return;
    if (Date.now() > until) fail("internal", there ? `${url} still runs ${there.version ?? "the version before"}` : `${url} does not answer as it should`, "Run banto deploy again in a minute.");
    await new Promise((next) => setTimeout(next, 2000));
  }
}

/** A new address takes a moment until it is known everywhere. */
async function openAt(url: string, setup: string): Promise<NonNullable<Place["keys"]>> {
  let last = "";
  for (let n = 0; n < 40; n++) {
    if (n) await new Promise((next) => setTimeout(next, 3000));
    try {
      const response = await fetch(`${url}/api/open`, { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${setup}`, "Content-Type": "application/json" }, body: "{}" });
      const body = (await response.json()) as Data;
      if (!body.error) return body as unknown as NonNullable<Place["keys"]>;
      last = String((body.error as Data).message);
      if ((body.error as Data).code === "refused") break;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  return fail("internal", `The workspace at ${url} did not open: ${last}`, "Run banto deploy again in a minute. It goes on from here.");
}
