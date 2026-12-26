import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MOVED, compareVersions, FORMAT, VERSION } from "../src/version.ts";
import { changes } from "../src/upgrade.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const all = mkdtempSync(join(tmpdir(), "obanto-upgrade-"));
const origin = join(all, "origin");
const next = "90.0.0", oneWay = "91.0.0", broken = "92.0.0";

const commits: Record<string, string> = {};
const git = (at: string, ...args: string[]) => execFileSync("git", ["-C", at, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const edit = (path: string, from: string | RegExp, to: string) => {
  const text = readFileSync(path, "utf8");
  assert.ok(typeof from === "string" ? text.includes(from) : from.test(text), `${path} has no ${from}`);
  writeFileSync(path, text.replace(from, to));
};
function release(version: string, more?: () => void) {
  edit(join(origin, "src/version.ts"), /VERSION = "[^"]+"/, `VERSION = "${version}"`);
  edit(join(origin, "CHANGELOG.md"), /^## /m, `## ${version}\n\n- News of ${version}\n\n## `);
  more?.();
  git(origin, "commit", "-qam", version);
  commits[version] = git(origin, "rev-parse", "HEAD");
  // Work that goes on after a version reaches nobody.
  writeFileSync(join(origin, "src/unfinished.ts"), version);
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "After it");
}

before(() => {
  mkdirSync(origin);
  for (const path of ["src", "blueprints", "package.json", "CHANGELOG.md", "docs/ja/changelog.md"]) cpSync(join(root, path), join(origin, path), { recursive: true });
  git(origin, "init", "-q", "-b", "main");
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "first");
  commits[VERSION] = git(origin, "rev-parse", "HEAD");
  release(next);
});
after(() => rmSync(all, { recursive: true, force: true }));

const clone = (name: string, version = VERSION) => {
  const at = join(all, name);
  git(all, "clone", "-q", origin, at);
  git(at, "reset", "-q", "--hard", commits[version]!);
  return at;
};
const obanto = (engine: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const { NODE_TEST_CONTEXT: _, CI: __, ...rest } = process.env;
    const child = spawn(process.execPath, [join(engine, "src/cli.ts"), ...args], { cwd: all, env: { ...rest, OBANTO_HOME: join(all, "home"), LANG: "C", LC_ALL: "C", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code: code!, out, err }));
  });
const versionOf = (engine: string) => /VERSION = "([^"]+)"/.exec(readFileSync(join(engine, "src/version.ts"), "utf8"))![1];

test("the version is the same everywhere, and both change logs know it", () => {
  assert.equal(JSON.parse(read("package.json")).version, VERSION);
  assert.equal(JSON.parse(read("package-lock.json")).version, VERSION);
  const versions = (path: string) => [...read(path).matchAll(/^## (\d+\.\d+\.\d+)/gm)].map((m) => m[1]);
  assert.equal(versions("CHANGELOG.md")[0], VERSION);
  assert.deepEqual(versions("docs/ja/changelog.md"), versions("CHANGELOG.md"));
  assert.ok(compareVersions("0.10.0", "0.9.1") > 0 && compareVersions(null, "0.0.1") < 0);
  assert.equal(changes("# x\n\n## 3.0.0\n\nc\n\n## 2.0.0\n\nb\n\n## 1.0.0\n\na\n", "1.0.0", "2.0.0"), "## 2.0.0\n\nb");
});

test("one command brings the engine and a workspace on this computer up to date, and back", async () => {
  const engine = clone("engine"), folder = join(all, "ws");
  assert.equal((await obanto(engine, ["init", folder, "--preset", "booking"])).code, 0);
  await obanto(engine, ["create", "sessions", "title=Kept", "startsAt=2099-01-01", "capacity=5", "price=1", "--dir", folder]);

  const look = await obanto(engine, ["upgrade", "--look", "--dir", folder]);
  assert.match(look.out, /90\.0\.0 is out[\s\S]*News of 90\.0\.0/);
  assert.equal(versionOf(engine), VERSION);

  const done = await obanto(engine, ["upgrade", "--dir", folder]);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /Obanto is now 90\.0\.0/);
  assert.equal(git(engine, "rev-parse", "HEAD"), commits[next]);
  assert.equal(git(engine, "branch", "--show-current"), "main");
  assert.match((await obanto(engine, ["find", "sessions", "--dir", folder])).out, /Kept/);
  assert.match((await obanto(engine, ["upgrade", "--dir", folder])).out, /is the newest/);
  assert.deepEqual(readdirSync(join(folder, ".obanto")).filter((n) => /trial|before/.test(n)), []);
  assert.equal(git(engine, "worktree", "list").split("\n").length, 1);

  assert.equal((await obanto(engine, ["upgrade", "--to", VERSION, "--dir", folder])).code, 0);
  assert.equal(versionOf(engine), VERSION);
  assert.match((await obanto(engine, ["find", "sessions", "--dir", folder])).out, /Kept/);
});

test("changes of one's own are never overwritten", async () => {
  const engine = clone("own");
  writeFileSync(join(engine, "src/pages.ts"), `${readFileSync(join(engine, "src/pages.ts"), "utf8")}\n// mine\n`);
  const dirty = await obanto(engine, ["upgrade"]);
  assert.equal(dirty.code, 1);
  assert.match(dirty.err, /changed by hand[\s\S]*src\/pages\.ts/);
  git(engine, "commit", "-qam", "Mine");
  assert.match((await obanto(engine, ["upgrade"])).err, /changes of its own[\s\S]*Mine/);
  assert.match(readFileSync(join(engine, "src/pages.ts"), "utf8"), /\/\/ mine/);
  git(engine, "merge", "-q", "--no-edit", commits[next]!);
  assert.match((await obanto(engine, ["upgrade"])).out, /is the newest/);
});

test("a workspace online follows, and goes back when the new version does not answer", async () => {
  // Stands in for Cloudflare: what is deployed answers /health with the version of the files it came from.
  let running = VERSION, dead = "", format = FORMAT;
  const server = createServer(async (req, res) => {
    if (req.url === "/health") return res.writeHead(running === dead ? 500 : 200).end(running === dead ? "no" : JSON.stringify({ ok: true, version: running, format }));
    running = /VERSION = "([^"]+)"/.exec(readFileSync(decodeURIComponent(req.url!.slice(1)), "utf8"))![1]!;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const stand = join(all, "wrangler.mjs");
  writeFileSync(stand, `import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "deploy") {
  const { main } = JSON.parse(readFileSync(args[args.indexOf("--config") + 1], "utf8"));
  await fetch("${url}/" + encodeURIComponent(main.replace("cloudflare.ts", "version.ts")));
  writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "deploy", targets: ["${url}"] }) + "\\n");
}`);
  const env = { OBANTO_WRANGLER: stand, OBANTO_PATIENCE: "100" };
  const engine = clone("cloud"), folder = join(all, "online");
  try {
    await obanto(engine, ["init", folder]);
    mkdirSync(join(folder, ".obanto/cloudflare"));
    writeFileSync(join(folder, ".obanto/cloudflare/place.json"), JSON.stringify({ name: "x", files: true, url, keys: { owner: "o", banto: "b", join: "" } }));

    dead = next;
    const failed = await obanto(engine, ["upgrade", "--dir", folder], env);
    assert.equal(failed.code, 1);
    assert.match(failed.err, /runs the version before again/);
    assert.deepEqual([running, versionOf(engine)], [VERSION, VERSION]);

    dead = "";
    const done = await obanto(engine, ["upgrade", "--dir", folder], env);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /now runs Obanto 90\.0\.0/);
    assert.deepEqual([running, versionOf(engine)], [next, next]);

    // Another copy, still at the earlier version, does not take it back by accident.
    assert.match((await obanto(clone("late"), ["deploy", "--dir", folder], env)).err, /newer than this copy/);
    running = VERSION;
    assert.match((await obanto(engine, ["upgrade", "--dir", folder], env)).out, /now runs Obanto 90\.0\.0/, "a second workspace of the same engine");

    // Once something is in the archive, no version may come back that does not know it.
    const version = join(origin, "src/version.ts");
    release("90.1.0", () => (edit(version, "ARCHIVED = ", "ARCHIVED: number = "), edit(version, "MOVED = ", "MOVED: number = ")));
    release("90.2.0", () => edit(version, "MOVED: number = ", "MOVED = "));
    running = "90.2.0";
    format = MOVED;
    const aware = clone("aware", "90.2.0");
    assert.match((await obanto(aware, ["upgrade", "--to", "90.1.0", "--dir", folder], env)).err, /in the archive/);
    assert.deepEqual([running, versionOf(aware)], ["90.2.0", "90.2.0"]);
    format = FORMAT;
    assert.equal((await obanto(aware, ["upgrade", "--to", "90.1.0", "--dir", folder], env)).code, 0);
    running = next;

    release(oneWay, () => edit(join(origin, "src/version.ts"), /FORMAT = \d+/, `FORMAT = ${MOVED + 1}`));
    const asks = await obanto(engine, ["upgrade", "--dir", folder], env);
    assert.match(asks.err, /cannot go back[\s\S]*export[\s\S]*--yes/);
    assert.equal(running, next);

    // On this computer a copy is kept, and an engine that is too old says so.
    const here = clone("here", next), local = join(all, "local");
    await obanto(here, ["init", local]);
    const moved = await obanto(here, ["upgrade", "--dir", local]);
    assert.equal(moved.code, 0, moved.err);
    assert.ok(existsSync(join(local, `.obanto/before-${oneWay}/.obanto/workspace.db`)));
    await obanto(here, ["describe", "--dir", local]);
    assert.match((await obanto(clone("old"), ["describe", "--dir", local])).err, /newer version of Obanto/);
    assert.match((await obanto(here, ["upgrade", "--to", next, "--dir", local])).err, /not possible/);
  } finally {
    server.close();
  }
});

test("a copy here follows the workspace it speaks to, and only when nothing of its own is lost", async () => {
  let says = next;
  const server = createServer((_, res) => void res.writeHead(200, { "Content-Type": "application/json", "Obanto-Version": says }).end(JSON.stringify({ records: [], next: null })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const env = { OBANTO_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, OBANTO_KEY: "k" };
  const find = (engine: string, more: Record<string, string> = {}) => obanto(engine, ["find", "a"], { ...env, ...more });
  try {
    const engine = clone("follows");
    const first = await find(engine);
    assert.equal(first.code, 0, first.err);
    assert.deepEqual(JSON.parse(first.out).records, []);
    assert.match(first.err, /went from .* to 90\.0\.0/);
    assert.equal(git(engine, "rev-parse", "HEAD"), commits[next]);
    assert.equal((await find(engine)).err, "");
    says = VERSION;
    await find(engine);
    assert.equal(versionOf(engine), next, "never back");

    says = "99.0.0";
    assert.match((await find(engine)).err, /stays at 90\.0\.0, because the place it came from does not have/);
    assert.equal((await find(engine)).err, "", "said once");
    says = oneWay;
    assert.equal((await find(engine)).err, "", "not at every new number either");
    rmSync(join(engine, ".git/obanto-follow"));
    assert.match((await find(engine)).err, /keeps data in another way/);

    says = next;
    const own = clone("follows-own");
    writeFileSync(join(own, "src/pages.ts"), `${readFileSync(join(own, "src/pages.ts"), "utf8")}\n// mine\n`);
    assert.match((await find(own)).err, /changes of its own/);
    assert.match(readFileSync(join(own, "src/pages.ts"), "utf8"), /mine/);
    const branch = clone("follows-branch");
    git(branch, "switch", "-qc", "work");
    assert.match((await find(branch)).err, /not on the branch main/);
    assert.equal(versionOf(branch), VERSION);

    const mcp = clone("follows-mcp");
    const child = spawn(process.execPath, [join(mcp, "src/cli.ts"), "mcp"], { cwd: all, env: { ...process.env, ...env, OBANTO_HOME: join(all, "home") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    await new Promise((r) => child.on("close", r));
    assert.deepEqual(out.trim().split("\n").length, 1, "nothing but the protocol");
    assert.equal(versionOf(mcp), next);
  } finally {
    server.close();
  }
});

test("a version that cannot open the workspace changes nothing", async () => {
  release(broken, () => edit(join(origin, "src/workspace.ts"), "createSystem(db);", 'throw new Error("broken on purpose");'));
  const engine = clone("safe", oneWay), folder = join(all, "safe-ws");
  await obanto(engine, ["init", folder]);
  const tried = await obanto(engine, ["upgrade", "--dir", folder]);
  assert.equal(tried.code, 1);
  assert.match(tried.err, /nothing has changed[\s\S]*broken on purpose/);
  assert.equal(versionOf(engine), oneWay);
});
