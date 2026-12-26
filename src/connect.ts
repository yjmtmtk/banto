import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { onlineAt } from "./deploy.ts";
import { fail } from "./errors.ts";
import { handle } from "./http.ts";
import { loggedIn, workspaceUrl } from "./login.ts";
import { hasLocal, type LocalWorkspace, localKeys, openLocal } from "./node.ts";
import type { Data } from "./types.ts";
import { VERSION } from "./version.ts";

/** The command line itself, also when it was built to JavaScript. */
export const SELF = fileURLToPath(new URL(`./cli${extname(import.meta.url)}`, import.meta.url));
/** From npm it has a name. From a copy of the repository it is found by its path. */
export const NAMED = /[\\/]node_modules[\\/]/.test(SELF);
export const OBANTO = NAMED ? "obanto" : `node ${/\s/.test(SELF) ? JSON.stringify(SELF) : SELF}`;

const LOCAL = "http://localhost:8787";

/** A request to one workspace, with its key. */
export type Request_ = (path: string, init?: RequestInit) => Promise<Response>;

/** The version of the workspace this command spoke to. */
let last: string | null = null;
export const theirs = () => last;
export const far = (url: string, key: string): Request_ => async (path, init) => {
  const response = await fetch(url + path, { ...init, redirect: "error", headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${key}` } });
  last = response.headers.get("Obanto-Version") ?? last;
  return response;
};

/** A workspace that a command speaks to. local and owner are only there for one on this computer. */
export interface Connection {
  url: string;
  key: string;
  request: Request_;
  close: () => void;
  local?: LocalWorkspace;
  owner?: Request_;
  /** Operations go to the copy of the trial. */
  trial?: boolean;
}

/** The same workspace, but what is asked happens in the copy of its trial. Files are those of the workspace itself. */
export const inTrial = (workspace: Connection): Connection => ({ ...workspace, trial: true, request: (path, init) => workspace.request(path.replace(/^\/api\/(?!files\b)/, "/trial/api/"), init) });

/** A workspace here and a workspace far away are both used through HTTP, so both go through the same checks. */
export function connect(folder: string, owner: boolean, workspace?: string, here = false): Connection {
  const { OBANTO_URL, OBANTO_KEY, OBANTO_OWNER_KEY } = process.env;
  const named = workspace ?? OBANTO_URL;
  const url = named ? workspaceUrl(named) : null;
  const given = OBANTO_URL && url === workspaceUrl(OBANTO_URL) ? (owner ? (OBANTO_OWNER_KEY ?? OBANTO_KEY) : OBANTO_KEY) : undefined;
  if (url || !hasLocal(folder)) {
    const known = given ? { url: url!, key: given } : loggedIn(url);
    if (known && owner && !given) fail("forbidden", "A login acts as an AI, never as the owner", "To decide on a request, the person opens its link.");
    if (known) return { ...known, close: () => {}, request: far(known.url, known.key) };
    if (url) fail("unauthorized", `Not logged in to ${url}`, `Run: ${OBANTO} login ${url}`);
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

/** Calls one operation. What was refused is thrown. */
export async function api(request: Request_, op: string, input: Data): Promise<Data> {
  // POST /api/files is where a file is sent.
  const response = op === "files"
    ? await request(`/api/files?${new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)]))}`)
    : await request(`/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const body = (await response.json()) as Data;
  if (body.error) {
    const e = body.error as { code: "invalid"; message: string; hint?: string; details?: unknown };
    const theirs = response.headers.get("Obanto-Version");
    // Most of the time this is not the reason, so it comes after the hint.
    const apart = theirs === VERSION ? "" : `The workspace runs Obanto ${theirs ?? "before 0.2.0"} and this command line is ${VERSION}. If something is unknown to one of them, that is why.`;
    fail(e.code, e.message, [e.hint, apart].filter(Boolean).join(" ") || undefined, e.details);
  }
  return body;
}
