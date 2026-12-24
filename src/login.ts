import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { fail } from "./errors.ts";
import { DAY } from "./time.ts";
import type { Data } from "./types.ts";

/**
 * Connects the command line to a workspace far away. The person says yes on any device they registered; nobody copies a key.
 * The keys are in a file only this user can read. They act as an AI with the role of that person, never as the person.
 */
interface Known {
  key?: string;
  until?: string;
  /** A sign-in the person has not answered yet. */
  waiting?: { device: string; code: string; until: string };
}
type Workspaces = Record<string, Known>;

export const home = () => process.env.BANTO_HOME ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "banto");

function workspaces(): Workspaces {
  try {
    const [now, before] = ["workspaces.json", "shops.json"].map((name) => join(home(), name)) as [string, string];
    return JSON.parse(readFileSync(existsSync(now) || !existsSync(before) ? now : before, "utf8")) as Workspaces;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    return fail("invalid", `${join(home(), "workspaces.json")} cannot be read`, "Correct it, or delete it and log in again.");
  }
}

function save(url: string, known: Known | null) {
  const all = workspaces();
  if (known) all[url] = known;
  else delete all[url];
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  // Written aside first, so that the mode holds even when the file was there, and a stop in between loses nothing.
  const aside = join(home(), `.workspaces.${process.pid}`);
  writeFileSync(aside, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  renameSync(aside, join(home(), "workspaces.json"));
}

/** The address of a workspace as it was typed: with or without https://, or the one for connectors. */
export function workspaceUrl(text: string): string {
  const full = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(full)) return fail("invalid", `"${text}" is not the URL of a workspace`);
  const { protocol, hostname: host, origin } = new URL(full);
  if (protocol !== "https:" && !(protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(host)))
    return fail("invalid", "Use an https URL, so that nobody can read the key on the way");
  return origin;
}

const live = (known: Known | undefined) => (known?.key && known.until! > new Date().toISOString() ? known.key : null);

/** The key for a workspace someone logged in to. Without a URL, the only one there is. */
export function loggedIn(url: string | null): { url: string; key: string } | null {
  const all = workspaces();
  if (url) {
    const key = live(all[url]);
    return key ? { url, key } : null;
  }
  const open = Object.keys(all).filter((u) => live(all[u]));
  if (open.length > 1) return fail("invalid", "You are logged in to several workspaces", `Say which one with --workspace: ${open.join(", ")}`);
  return open[0] ? { url: open[0], key: live(all[open[0]])! } : null;
}

const send = async (url: string, path: string, form: Record<string, string>): Promise<Data> => {
  const response = await fetch(url + path, { method: "POST", redirect: "error", body: new URLSearchParams(form) }).catch(() => fail("internal", `Cannot reach ${url}`));
  return (await response.json().catch(() => fail("invalid", `${url} does not answer like a Banto workspace`, "Its engine may be older than this one."))) as Data;
};

/** Many AIs stop a command after two minutes. */
export const WAIT = 100_000;

/** Opens the page in the browser of this computer, if it has one. The link is printed anyway. */
function show(link: string) {
  const [command, ...args] = process.platform === "darwin" ? ["open", link] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", link] : process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? ["xdg-open", link] : [];
  if (command && process.env.BROWSER !== "none") spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/**
 * Two steps, because an AI sees what a command printed only when it ends: the first run gives the link, the next one, with wait,
 * returns as soon as the person has answered. Nobody has to say "done". With a person at the terminal it is one step.
 * null means that nobody has answered yet.
 */
export async function login(url: string, self: string, say: (text: string) => void, wait: boolean): Promise<string | null> {
  const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const now = () => new Date().toISOString();
  const known = workspaces()[url];
  let waiting = known?.waiting && known.waiting.until > now() ? known.waiting : null;
  const again = `${self} login ${url} --wait`;
  const redeem = async (): Promise<string | null> => {
    const answer = await send(url, "/oauth/token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: waiting!.device });
    if (typeof answer.access_token !== "string") {
      if (answer.error === "authorization_pending") return null;
      if (answer.error === "access_denied") return ended("The person declined");
      return answer.error === "expired_token" || answer.error === "invalid_grant" ? ended("The link was not used in time") : fail("internal", `${url} could not answer`, `Try again: ${again}`);
    }
    // One key per workspace. The one before is not left behind.
    if (known?.key) await send(url, "/oauth/revoke", { token: known.key }).catch(() => {});
    save(url, { key: answer.access_token, until: new Date(Date.now() + Number(answer.expires_in) * 1000).toISOString() });
    return `Logged in to ${url}, as an AI with the role this person may give. It ends after ${Math.round(Number(answer.expires_in) / 86_400)} days, or with: ${self} logout ${url}
Try it: ${self} describe${Object.keys(workspaces()).length > 1 ? ` --workspace ${url}` : ""}`;
  };
  const ended = (message: string): never => {
    save(url, known?.key ? { key: known.key, until: known.until! } : null);
    return fail("refused", message, `For a new link: ${self} login ${url}`);
  };
  const link = () => `${url}/oauth/device?code=${waiting!.code}`;
  if (waiting) {
    const done = await redeem();
    if (done) return done;
  } else {
    const given = await send(url, "/oauth/device", { client_name: `Banto CLI (${hostname()})` });
    if (!/^[A-Z]{4}-[A-Z]{4}$/.test(String(given.user_code)) || typeof given.device_code !== "string") return fail("invalid", `${url} does not know this way to log in`, "Its engine is older than this one. Update the workspace first.");
    waiting = { device: given.device_code, code: String(given.user_code), until: new Date(Date.now() + Number(given.expires_in) * 1000).toISOString() };
    save(url, { ...known, waiting });
    show(link());
  }
  const ask = `Waiting for the person. Give them this link and code; it opens on any device, best on the phone they registered:

  ${link()}
  Code: ${waiting.code}

The link works for 10 minutes.`;
  if (!wait && !terminal) return `${ask}

Show it to the person, then run this at once. It returns by itself when they have answered, so do not ask them to tell you:
  ${again}`;
  if (terminal) say(ask);
  const until = Date.now() + (terminal ? DAY : WAIT);
  while (Date.now() < until) {
    if (waiting.until <= now()) return ended("The link was not used in time");
    await new Promise((next) => setTimeout(next, 2000));
    const done = await redeem();
    if (done) return done;
  }
  say(`Nobody has answered yet. The link still works. Run it again: ${again}`);
  return null;
}

/** Ends the key at the workspace, then forgets it. */
export async function logout(url: string): Promise<string> {
  const known = workspaces()[url];
  if (!known) return `Not logged in to ${url}`;
  if (known.key) await send(url, "/oauth/revoke", { token: known.key });
  save(url, null);
  return `Logged out of ${url}. The key no longer works.`;
}

export const workspacesKnown = () => Object.keys(workspaces());
