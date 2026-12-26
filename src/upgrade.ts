import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { onlineAt, versionAt } from "./deploy.ts";
import { fail } from "./errors.ts";
import { workspacesKnown } from "./login.ts";
import { copyLocal, hasLocal } from "./node.ts";
import { DAY } from "./time.ts";
import { compareVersions, FORMAT, MOVED, VERSION } from "./version.ts";

/**
 * Brings this copy of the engine, and the workspace of a folder, to another version.
 *
 * The new version is first tried from a copy of its own, on a copy of the data. Only then does anything change.
 * What is online is checked afterwards, and goes back by itself when the new version does not answer.
 */

/** Where the engine is. Everything needed is loaded by now, so changing the files under a running command is safe. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Ran {
  code: number;
  out: string;
  err: string;
}
const run = (command: string, args: string[], env: Record<string, string> = {}): Promise<Ran> =>
  new Promise((resolve) => execFile(command, args, { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env }, maxBuffer: 1 << 26 }, (e, out, err) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out, err: err || (e && !out ? e.message : "") })));
const git = (...args: string[]) => run("git", ["-C", ROOT, ...args]);
async function must(...args: string[]): Promise<string> {
  const { code, out, err } = await git(...args);
  return code ? fail("internal", `git ${args[0]} did not work: ${err.trim().slice(-400)}`, "Nothing has changed.") : out.trim();
}

const say = (text: string) => console.error(`· ${text}`);

/** A version is the commit on main that raised the number, so what comes after it on main reaches nobody yet. Later touches of the file do not move it. */
async function released(): Promise<Map<string, string>> {
  const { code, out } = await git("log", "origin/main", "--first-parent", "--reverse", "--format=%H", "-G^export const VERSION = ", "--", "src/version.ts");
  const found = new Map<string, string>();
  for (const commit of code ? [] : out.split("\n").filter(Boolean)) {
    const version = /VERSION = "(\d+\.\d+\.\d+)"/.exec((await git("show", `${commit}:src/version.ts`)).out)?.[1];
    if (version && !found.has(version)) found.set(version, commit);
  }
  return found;
}
const newest = (versions: Map<string, string>) => [...versions.keys()].sort(compareVersions).at(-1) ?? null;

/** The parts of the change log after one version, up to another. */
export function changes(log: string, after: string, until: string): string {
  return log.split(/^(?=## )/m).filter((part) => {
    const version = /^## (\d+\.\d+\.\d+)/.exec(part)?.[1];
    return version && compareVersions(version, after) > 0 && compareVersions(version, until) <= 0;
  }).join("").trim();
}

/** Runs something with another version, from a copy of its files that is gone afterwards. */
async function withEngine<T>(ref: string, use: (cli: string) => Promise<T>): Promise<T> {
  const aside = join(mkdtempSync(join(tmpdir(), "obanto-engine-")), "engine");
  await must("worktree", "add", "--quiet", "--detach", aside, ref);
  try {
    return await use(join(aside, "src", "cli.ts"));
  } finally {
    await git("worktree", "remove", "--force", aside);
    rmSync(join(aside, ".."), { recursive: true, force: true });
  }
}

/** Opens a copy of the workspace with the engine at cli. What is wrong with it, or null. */
async function tryLocal(cli: string, folder: string, keep: string | null): Promise<string | null> {
  const trial = mkdtempSync(join(folder, ".obanto", "trial-"));
  try {
    copyLocal(folder, trial);
    if (keep) copyLocal(folder, keep);
    const { code, err } = await run(process.execPath, [cli, "describe", "--dir", trial], { OBANTO_URL: "", OBANTO_FILES: "", OBANTO_FILES_FROM: "" });
    return code ? err.trim().slice(-600) || "It did not open the workspace" : null;
  } finally {
    rmSync(trial, { recursive: true, force: true });
  }
}

/** The answers of wrangler, and its questions, go to the person as they are. */
const deployWith = (cli: string, folder: string, older = false) =>
  new Promise<boolean>((resolve) =>
    spawn(process.execPath, [cli, "deploy", "--dir", folder], { stdio: ["inherit", process.stderr, process.stderr], env: { ...process.env, ...(older ? { OBANTO_OLDER: "1" } : {}) } })
      .on("error", () => resolve(false)).on("close", (code) => resolve(code === 0)));

const fromGit = async () => {
  const top = await git("rev-parse", "--show-toplevel");
  return !top.code && realpathSync(top.out.trim()) === realpathSync(ROOT);
};
async function news() {
  const shallow = (await must("rev-parse", "--is-shallow-repository")) === "true";
  await must("fetch", "--quiet", ...(shallow ? ["--unshallow"] : []), "origin", "+refs/heads/*:refs/remotes/origin/*");
}

const AGAIN_MS = DAY;
/**
 * Brings this copy to the version of a workspace it just spoke to, when that one is newer. The workspace only gives the number;
 * the files come from where this copy came from. It never goes back, never touches a workspace, and leaves alone a copy that
 * somebody changed. The command at hand is done by now, so nothing runs twice.
 */
export async function follow(theirs: string | null, self: string) {
  if (!theirs || !/^\d+\.\d+\.\d+$/.test(theirs) || compareVersions(theirs, VERSION) <= 0 || !(await fromGit())) return;
  const note = resolve(ROOT, (await git("rev-parse", "--git-path", "obanto-follow")).out.trim());
  try {
    const last = JSON.parse(readFileSync(note, "utf8")) as { version: string; at: number };
    // Another command is at it, or it did not work a moment ago. Another number does not make it try at every answer.
    if (Date.now() - last.at < (last.version === theirs ? AGAIN_MS : AGAIN_MS / 24)) return;
  } catch {
    // Not tried yet.
  }
  const stay = (why: string) => say(`The workspace runs Obanto ${theirs}, and this copy stays at ${VERSION}, because ${why}. To do it by hand: ${self} upgrade`);
  try {
    writeFileSync(note, JSON.stringify({ version: theirs, at: Date.now() }));
    if ((await must("status", "--porcelain", "--untracked-files=no")) || (await must("log", "--oneline", "HEAD", "--not", "--remotes"))) return stay("it has changes of its own");
    if ((await must("branch", "--show-current")) !== "main") return stay("it is not on the branch main");
    await news();
    const target = (await released()).get(theirs);
    if (!target) return stay("the place it came from does not have that version");
    if ((await git("merge-base", "--is-ancestor", "HEAD", target)).code) return stay("it holds something that came after that version");
    // After this the data of a workspace kept on this computer could not go back. That is for a person to decide.
    if (Number(/FORMAT = (\d+)/.exec((await git("show", `${target}:src/version.ts`)).out)?.[1]) !== FORMAT) return stay("it keeps data in another way");
    await must("reset", "--quiet", "--keep", target);
    rmSync(note, { force: true });
    say(`This copy of Obanto went from ${VERSION} to ${theirs}, the version of the workspace`);
  } catch {
    stay("it could not be fetched");
  }
}

export async function upgrade(folder: string, options: { self: string; look: boolean; to?: string; yes: boolean; ja: boolean }): Promise<string> {
  const { self, look } = options;
  if (!(await fromGit())) fail("invalid", `${ROOT} is not a copy made with git, so it cannot be brought up to date by itself`, "Get it again: git clone https://github.com/yjmtmtk/obanto");
  await news();
  const versions = await released();
  const wanted: string = options.to?.replace(/^v/, "") ?? newest(versions) ?? fail("not_found", "No version was found where this copy came from", "In a copy of your own, bring the versions over first: git pull https://github.com/yjmtmtk/obanto main");
  const target = versions.get(wanted);
  if (!target) return fail("not_found", `There is no version ${wanted}`, `There are: ${[...versions.keys()].join(", ")}`);

  const head = await must("rev-parse", "HEAD");
  const has = !(await git("merge-base", "--is-ancestor", target, "HEAD")).code;
  // Without --to, never backwards. With changes of its own a copy may already have the version in it.
  const move = options.to ? wanted !== VERSION : !has && compareVersions(wanted, VERSION) > 0;
  const next = move ? wanted : VERSION;
  const back = compareVersions(next, VERSION) < 0;
  const format = move ? Number(/FORMAT = (\d+)/.exec((await git("show", `${target}:src/version.ts`)).out)?.[1] ?? 0) : FORMAT;
  if (back && format < FORMAT) fail("refused", `Going back to ${wanted} is not possible: the data has moved on since`, "A copy from before the upgrade can be used with that version, without what was written since.");
  const place = onlineAt(folder);
  const theirs = place ? await versionAt(place.url) : null;
  if (place && !theirs) fail("internal", `${place.url} does not answer`, "Nothing has changed. Try again in a moment.");
  const local = !place && hasLocal(folder);
  // It reads more than it writes when it knows the archive.
  const reads = move ? Math.max(format, ...[...(await git("show", `${target}:src/version.ts`)).out.matchAll(/(?:ARCHIVED|MOVED) = (\d+)/g)].map((m) => Number(m[1]))) : MOVED;
  if (back && theirs?.format && theirs.format > reads) fail("refused", `Going back to ${wanted} is not possible: part of its data is in the archive, in a way that version does not know`, "Nothing has changed.");
  const outdated = !!place && theirs!.version !== next;

  const log = move && !back ? changes((await git("show", `${target}:${options.ja ? "docs/ja/changelog.md" : "CHANGELOG.md"}`)).out, VERSION, wanted) : "";
  const oneWay = format > FORMAT || (!!place && theirs!.format !== null && format > theirs!.format);
  if (look) {
    if (!move && !outdated) return `Obanto ${VERSION} is the newest.${await others(self, VERSION)}`;
    return `${move ? `Obanto ${wanted} is out. This is ${VERSION}.\n\n${log}` : `${place!.url} runs ${theirs!.version ?? "a version before 0.2.0"}. This copy is ${VERSION}.`}${oneWay ? "\n\nAfter this one, going back is not possible." : ""}

Nothing has changed. To upgrade: ${self} upgrade${place || local ? ` --dir ${folder}` : ""}`;
  }

  if (move) {
    const changed = await must("status", "--porcelain", "--untracked-files=no");
    if (changed) fail("refused", `Files in ${ROOT} were changed by hand`, "Nothing has changed. Commit them, or put them aside with git stash, then run it again.", changed.split("\n"));
    const own = await must("log", "--oneline", "HEAD", "--not", "--remotes");
    if (own) fail("refused", `This copy of Obanto has changes of its own, so version ${wanted} cannot simply take its place`, `Nothing has changed. In ${ROOT}: git merge ${target.slice(0, 12)}, then npm test. After that, run it again to bring the workspace up to date.`, own.split("\n"));
  }
  if (oneWay && place && !options.yes) fail("refused", `After ${next}, ${place.url} cannot go back to the version before`, `Nothing has changed. Make a copy first: ${self} export before-${next}.json --owner --dir ${folder}. Then run the upgrade again with --yes.`);

  let kept = "";
  if (move && local) {
    say(`Trying ${wanted} on a copy of the workspace`);
    const keep = oneWay ? join(folder, `.obanto/before-${wanted}`) : null;
    const wrong = await withEngine(target, (cli) => tryLocal(cli, folder, keep));
    if (wrong) fail("internal", `Version ${wanted} does not work with this workspace, so nothing has changed. It goes on with ${VERSION}`, "Tell the makers of Obanto: https://github.com/yjmtmtk/obanto/issues", wrong);
    if (keep) kept = `\nThe data as it was before is in ${keep}.`;
  }
  if (move) {
    say(`${back ? "Going back" : "Changing"} from ${VERSION} to ${wanted}`);
    await must("reset", "--quiet", "--keep", target);
  }
  if (outdated && !(await deployWith(join(ROOT, "src", "cli.ts"), folder, back))) {
    const now = await versionAt(place!.url);
    if (move) await git("reset", "--quiet", "--keep", head);
    // Deploying may have stopped before anything changed.
    if (now && now.version === theirs!.version) fail("internal", `Version ${next} could not be put online. ${place!.url} goes on with the version before, and so does this copy`, "What went wrong is above.");
    const before = move ? head : versions.get(theirs!.version ?? "");
    if (oneWay || !before) return fail("internal", `Version ${next} does not work at ${place!.url}, and it could not go back by itself`, "What went wrong is above. In the Cloudflare dashboard, the Worker has its earlier versions under Deployments.");
    say("It does not work, so going back to the version before");
    if (!(await withEngine(before, (cli) => deployWith(cli, folder, true)))) fail("internal", `Version ${next} does not work at ${place!.url}, and going back did not work either`, "What went wrong is above. In the Cloudflare dashboard, the Worker has its earlier versions under Deployments.");
    fail("internal", `Version ${next} did not work at ${place!.url}, so it runs the version before again. No data was lost`, "Tell the makers of Obanto: https://github.com/yjmtmtk/obanto/issues");
  }

  if (!move && !outdated) return `Obanto ${VERSION} is the newest${place ? `, and ${place.url} runs it` : ""}. Nothing to do.${await others(self, VERSION)}`;
  return `${place ? `${place.url} now runs Obanto ${next}` : `Obanto is now ${next}`}${move ? `. It was ${VERSION}` : ""}. Data, keys and registered devices are as they were.${kept}${log ? `\n\n${log}\n\nTell the person in a sentence or two what is new for them, in their language.` : ""}${move ? `

An AI app or an obanto serve that is running keeps ${VERSION} until it is started again.` : ""}${await others(self, next)}`;
}

/** Workspaces used from here through a login. Whoever has the folder has to upgrade them. */
async function others(self: string, version: string): Promise<string> {
  const found = await Promise.all(workspacesKnown().map(async (url) => ({ url, at: await versionAt(url) })));
  const old = found.filter((f) => f.at && compareVersions(f.at.version, version) < 0);
  return old.length ? `

These workspaces run an earlier version: ${old.map((f) => `${f.url} (${f.at!.version ?? "before 0.2.0"})`).join(", ")}
They are upgraded on the computer they were put online from: ${self} upgrade, in their folder. Without that, ask whoever set them up. They go on working meanwhile.` : "";
}
