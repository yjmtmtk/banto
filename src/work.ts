import { tidy } from "./files.ts";
import type { Backend } from "./http.ts";
import { runImports } from "./imports.ts";
import type { Message } from "./post.ts";
import { push } from "./push.ts";
import { shelve } from "./stacks.ts";
import type { Workspace } from "./workspace.ts";

/** Sends queued messages and clears files that can go. Whoever runs the workspace calls it regularly. */
export async function work(backend: Backend, secrets: Record<string, string | undefined>, send: typeof fetch = fetch) {
  const { workspace } = backend;
  await workspace.stacks.reaching(() => workspace.tick());
  if (workspace.arrival.on) return;
  const twins = new Map<string, number>();
  // Nothing leaves a copy, and its files are those of the real one.
  if (workspace.copy.about) return void (await runImports(workspace));
  await Promise.all(workspace.post.due().map((message) => {
    if (message.url.startsWith("push:")) return ring(workspace, message, send);
    // The same words twice at once get different times, and so different signatures. Otherwise the second would look like a copy.
    const words = `${message.hook} ${message.body}`;
    const before = twins.get(words) ?? 0;
    twins.set(words, before + 1);
    return deliver(workspace, message, secrets, send, before);
  }));
  await runImports(workspace);
  workspace.busy ||= workspace.imports.next() !== null;
  await tidy(backend);
  await workspace.trial.go();
  if (!workspace.trial.copying) await shelve(workspace, backend.blobs);
}

/** Why a message was not sent, in words of our own. */
class Unsent extends Error {}
/** The text of other errors can hold the address, and with it a secret. */
const why = (e: unknown) => (e instanceof Unsent ? e.message : e instanceof Error && e.name === "TimeoutError" ? "No answer within 10 seconds" : "Could not connect");

/** A notice on a phone. */
async function ring(workspace: Workspace, message: Message, send: typeof fetch) {
  const to = workspace.phones.toDevice(message);
  if (!to) return workspace.phones.dropMessage(message.id);
  const { error, gone = false } = await push(workspace, to.device, to.message, send).catch((e: unknown) => ({ error: why(e), gone: false }));
  workspace.phones.settleNotice(message, error, gone);
}

/** A message to another service. */
async function deliver(workspace: Workspace, message: Message, secrets: Record<string, string | undefined>, send: typeof fetch, before: number) {
  let error: string | null = null;
  try {
    const url = message.url.startsWith("$") ? secrets[message.url.slice(1)] : message.url;
    if (!url) throw new Unsent(`The environment variable ${message.url.slice(1)} is not set`);
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Unsent("The address is not an http(s) URL");
    const at = Math.floor(Date.now() / 1000) - before;
    const response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Obanto-Message": message.id, "Obanto-Signature": `t=${at},v1=${await sign(workspace.post.secretOf(message.hook), `${at}.${message.body}`)}` },
      body: message.body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.status >= 300) error = `HTTP ${response.status}`;
  } catch (e) {
    error = why(e);
  }
  workspace.post.settle(message.id, message.attempts, error);
}

async function sign(secret: string, text: string) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, bytes.encode(text))).toString("hex");
}
