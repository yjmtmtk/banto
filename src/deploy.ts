import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ErrorCode, fail } from "./errors.ts";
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
    cache: { enabled: false },
    exports: { Pages: { type: "worker", cache: { enabled: true } } },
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

interface Lost {
  to: string;
  /** Whether it stops at the very change. Otherwise the clock has to do, which Cloudflare reads only roughly. */
  exact: boolean;
  /** It went back before, and did not open there. */
  unfinished: boolean;
  changes: number;
  people: { name: string; changes: number }[];
  collections: { collection: string; records: number }[];
  settings: number;
  first: string | null;
  last: string | null;
}

/**
 * Takes the whole database of a workspace back to an earlier moment. A secret that is only there meanwhile shows the Worker that this is whoever
 * holds the Cloudflare account, so it also works when the workspace no longer opens, and nobody who only has a key can do it.
 */
export async function rewind(folder: string, options: { to?: string; back: boolean; yes: boolean; name?: string; url?: string; base: string }): Promise<string> {
  if (!options.to === !options.back) fail("invalid", "Say where to: banto rewind --to \"2027-01-31 09:30\", or --back for just before the last time it went back");
  const moment = options.to === undefined ? null : new Date(options.to);
  if (moment && Number.isNaN(moment.getTime())) fail("invalid", `"${options.to}" is not a moment`, "Write it like 2027-01-31 09:30. It is meant by the clock of this computer.");
  const home = join(folder, ".banto", "cloudflare");
  const note = join(home, "place.json");
  const place = existsSync(note) ? (JSON.parse(readFileSync(note, "utf8")) as Place) : null;
  const url = (options.url ?? place?.url)?.replace(/\/+$/, "");
  const name = options.name ?? place?.name;
  if (!url || !name) return fail("invalid", "This folder has no workspace on Cloudflare", "Only Cloudflare keeps what is needed to go back. Go to the folder it was deployed from, or say which: --name my-worker --url https://…. On your own computer, the workspace is the folder .banto: put back a copy of it.");
  const own = join(home, "wrangler.json");
  const which = ["--name", name, ...(existsSync(own) ? ["--config", own] : [])];

  const secret = randomBytes(24).toString("base64url");
  const drawer = mkdtempSync(join(tmpdir(), "banto-"));
  say("Showing the Worker that this account may do it");
  try {
    const file = join(drawer, "secrets.json");
    writeFileSync(file, JSON.stringify({ BANTO_REWIND: secret }), { mode: 0o600 });
    const { code, text } = await wrangler(["secret", "bulk", file, ...which], {}, true);
    if (code) fail("unauthorized", `Cloudflare did not take it: ${text.trim().slice(-400)}`, "Sign in with the account the Worker belongs to: npx wrangler login");
  } finally {
    rmSync(drawer, { recursive: true, force: true });
  }

  const ask = async (body: Data): Promise<Data> => {
    const until = Date.now() + Number(process.env.BANTO_PATIENCE ?? 120_000);
    for (;;) {
      const answer = await fetch(`${url}/api/rewind`, { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) })
        .then(async (r) => ({ status: r.status, body: (await r.json()) as Data }), (e: Error) => ({ status: 0, body: { error: { message: e.message } } as Data }));
      if (answer.status === 200) return answer.body;
      if (answer.status === 404) return fail("refused", `${url} runs a version of Banto that cannot go back yet`, "Bring it up to date first: banto upgrade");
      const error = answer.body.error as { code?: ErrorCode; message: string; hint?: string };
      // It takes a few seconds until every place knows the secret, and until the workspace is there again.
      if ((answer.status && ![401, 429, 503].includes(answer.status)) || Date.now() > until) return fail(error.code ?? "internal", error.message, error.hint);
      await new Promise((next) => setTimeout(next, 2000));
    }
  };

  let left = false;
  try {
    const where = moment ? { to: moment.toISOString() } : { back: true };
    const lost = (await ask(where)) as unknown as Lost;
    left = lost.unfinished;
    const at = (iso: string) => new Date(iso).toLocaleString("sv-SE");
    const what = `Back to ${at(lost.to)} (the clock of this computer).${lost.exact ? "" : " For this moment Cloudflare can be a minute off. Afterwards it says which change is the last one still there."}

${lost.changes ? `This goes away: ${lost.changes} ${lost.changes === 1 ? "change" : "changes"}, from ${at(lost.first!)} to ${at(lost.last!)}
  by ${lost.people.map((p) => `${p.name || "visitors"} (${p.changes})`).join(", ")}${lost.collections.length ? `
  in ${lost.collections.map((c) => `${c.collection} (${c.records} records)`).join(", ")}` : ""}${lost.settings ? `
  and ${lost.settings} ${lost.settings === 1 ? "change" : "changes"} to how the workspace works` : ""}` : "Nothing was changed since then."}

Who may come in stays as it is now, what was erased for good stays erased, and nothing is sent twice.`;
    if (!options.yes) return `${what}\n\nNothing has happened yet. Show this to the person, and if they want it: ${options.base} ${options.back ? "--back" : `--to ${JSON.stringify(options.to)}`} --yes`;

    const token = randomBytes(12).toString("hex");
    say(`Going back to ${at(lost.to)}`);
    await ask({ ...where, token });
    left = true;
    const until = Date.now() + Number(process.env.BANTO_PATIENCE ?? 120_000);
    let has: string | null;
    for (;;) {
      await new Promise((next) => setTimeout(next, Number(process.env.BANTO_PAUSE ?? 3000)));
      const { last } = (await ask({})) as { last?: { token: string; last: string | null } };
      has = last?.last ?? null;
      if (last?.token === token) break;
      if (Date.now() > until) fail("internal", `${url} did not go back in time`, "Look again in a minute with the same command, without --yes.");
    }
    left = false;
    return `${url} is as it was at ${at(lost.to)}.${has ? ` The last change it still has is from ${at(has)}.` : ""} Everyone signs in to the dashboard again.${lost.changes ? `\nTo undo this, within 30 days: ${options.base} --back` : ""}`;
  } catch (e) {
    if (left) say(`It went back but has not opened yet. ${options.base} --back leads to just before`);
    throw e;
  } finally {
    // As long as it is not in order there, the Worker has to know that something is still to do.
    if (!left) await wrangler(["secret", "delete", "BANTO_REWIND", ...which], {}, true);
  }
}
