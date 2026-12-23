import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { owner, preset } from "./helpers.ts";
import { openLocal } from "../src/node.ts";
import { call } from "../src/ops.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test("a workspace moves from a folder to Cloudflare with one command, and a second one only updates it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "banto-deploy-"));
  const calls: string[][] = [];
  const taken = new Set(["mine"]);
  let mf: Miniflare | null = null;
  // Stands in for wrangler. Deploying starts the Worker of the written configuration on workerd.
  const control = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const { args, secrets } = JSON.parse(text) as { args: string[]; secrets: Record<string, string> };
    calls.push(args);
    const answer = (code: number, more = {}) => res.end(JSON.stringify({ code, ...more }));
    if (args[0] === "deployments") return taken.has(args[3]!) ? answer(0) : answer(1, { text: "This Worker does not exist on your account. [code: 10007]" });
    if (args[0] !== "deploy") return answer(0, { text: "ok" });
    const config = JSON.parse(readFileSync(args[2]!, "utf8"));
    if (!mf) {
      const { outputFiles } = await build({ entryPoints: [config.main], bundle: true, format: "esm", write: false, external: ["cloudflare:*", "node:*"], target: "es2022" });
      mf = new Miniflare(convertV4MiniflareOptions({
        modules: true, script: outputFiles[0]!.text, compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
        durableObjects: { SHOP: { className: config.durable_objects.bindings[0].class_name, useSQLite: true } }, r2Buckets: [config.r2_buckets[0].binding], bindings: secrets,
      }));
    }
    answer(0, { url: String(await mf.ready).replace(/\/$/, "") });
  });
  await new Promise<void>((r) => control.listen(0, "127.0.0.1", r));
  const stand = join(folder, "wrangler.mjs");
  writeFileSync(stand, `import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), at = args.indexOf("--secrets-file");
const answer = await (await fetch("http://127.0.0.1:${(control.address() as { port: number }).port}", { method: "POST", body: JSON.stringify({ args, secrets: at < 0 ? {} : JSON.parse(readFileSync(args[at + 1], "utf8")) }) })).json();
if (answer.text) console.log(answer.text);
if (answer.url) writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "deploy", targets: [answer.url] }) + "\\n");
process.exit(answer.code);`);
  const banto = (...args: string[]) => new Promise<{ code: number; text: string }>((resolve) => {
    let text = "";
    const child = spawn(process.execPath, [cli, ...args, "--dir", workspace], { env: { ...process.env, BANTO_WRANGLER: stand }, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (text += part));
    child.on("close", (code) => resolve({ code: code!, text }));
  });
  const workspace = join(folder, "My Workspace");
  try {
    assert.equal((await banto("init", workspace)).code, 0);
    const servers = () => JSON.parse(readFileSync(join(workspace, ".mcp.json"), "utf8")).mcpServers;
    assert.deepEqual(servers().banto.args, [cli, "mcp"]);
    const local = openLocal(workspace);
    call(local.workspace, owner, "apply", { blueprint: preset("booking") });
    call(local.workspace, owner, "create", { collection: "sessions", data: { title: "藍染め", startsAt: "2099-01-01", capacity: 5, price: 3000 } });
    local.close();
    writeFileSync(join(folder, "a.txt"), "kept");
    const sent = JSON.parse((await banto("upload", join(folder, "a.txt"))).text.replace(/\(node:[\s\S]*$/, "")).file.id;

    const clash = await banto("deploy", "--name", "mine");
    assert.match(clash.text, /already a Worker called/);
    assert.ok(!calls.some((c) => c[0] === "deploy"), "nothing of someone else is replaced");

    const first = await banto("deploy");
    assert.equal(first.code, 0, first.text);
    assert.match(first.text, /Your workspace is online/);
    const place = JSON.parse(readFileSync(join(workspace, ".banto", "cloudflare", "place.json"), "utf8"));
    assert.deepEqual([place.name, place.setup, place.moving], ["my-workspace", undefined, undefined]);
    assert.ok(calls.some((c) => c.join(" ").startsWith("r2 bucket create my-workspace-files")));
    assert.ok(calls.some((c) => c.join(" ").startsWith("secret delete BANTO_SETUP")));
    assert.ok(!existsSync(join(workspace, ".banto", "cloudflare", "secrets.json")) && !existsSync(join(workspace, ".banto", "moving.json")));
    assert.equal(servers().banto.url, `${place.url}/mcp`);
    const ask = async (path: string, body?: unknown) => fetch(place.url + path, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${place.keys.banto}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(((await (await ask("/api/find", { collection: "sessions" })).json()) as any).records[0].title, "藍染め");
    assert.equal(await (await ask(`/files/${sent}`)).text(), "kept");
    assert.equal((await fetch(first.text.match(/http\S+\/join/)![0])).status, 200);

    const second = await banto("deploy");
    assert.equal(second.code, 0, second.text);
    assert.match(second.text, /up to date/);
    assert.ok(!second.text.includes("bnt_"), "keys are shown once");
    assert.ok(!calls.at(-1)!.includes("--secrets-file"));
    assert.match((await banto("deploy", "--name", "other")).text, /already on Cloudflare as/);
  } finally {
    control.close();
    await (mf as Miniflare | null)?.dispose();
    rmSync(folder, { recursive: true, force: true });
  }
});
