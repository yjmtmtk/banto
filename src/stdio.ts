import { createInterface } from "node:readline";
import { OBANTO, connect, theirs } from "./connect.ts";
import { onlineAt } from "./deploy.ts";
import { newId } from "./ids.ts";
import { handleMcp } from "./mcp.ts";
import { hasLocal, localKeys, openLocal, serve } from "./node.ts";
import { waits } from "./ops.ts";
import type { Data } from "./types.ts";
import { follow } from "./upgrade.ts";

/** MCP over standard input and output, for the workspace of a folder or for one far away. */
export async function speak(folder: string, port: number, workspace?: string, here = false): Promise<void> {
  const remote = workspace || process.env.OBANTO_URL || !hasLocal(folder) || (onlineAt(folder) && !here) ? connect(folder, false, workspace) : null;
  const local = remote ? null : openLocal(folder);
  // The person at this computer started it, so it is the owner's AI. Each start is a connection of its own.
  const actor = local ? { ...local.workspace.people.authenticate(localKeys(folder).owner).actor, connection: newId("conn") } : null;
  // Also serve the pages, so that confirmations can be opened. If a server already runs, leave it to that one.
  const window = local ? await serve(local, { port }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EADDRINUSE") throw e;
    return null;
  }) : null;
  if (local) local.workspace.base = `http://localhost:${port}`;
  let session: string | null = null;
  let followed: string | null = null;
  let following: Promise<void> | undefined;
  // Standard output carries the protocol, so logs go to standard error.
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
        if (local) {
          const reply = await handleMcp(local.workspace, actor!, message, { base: `http://localhost:${port}`, session });
          session = reply.session ?? session;
          body = reply.body;
        }
        else {
          const params = (message.params ?? {}) as Data;
          const version = ((params._meta ?? {}) as Data)["io.modelcontextprotocol/protocolVersion"];
          const response = await remote!.request("/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Method": String(message.method),
              ...(version ? { "MCP-Protocol-Version": String(version) } : {}), ...(session ? { "Mcp-Session-Id": session } : {}), ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
            },
            body: line,
          });
          session = response.headers.get("Mcp-Session-Id") ?? session;
          // This one goes on as it is. The next start finds the newer files.
          if (theirs() !== followed) following = follow((followed = theirs()), OBANTO);
          const text = await response.text();
          body = text ? JSON.parse(text) : null;
        }
        if (body) console.log(JSON.stringify(body));
      } catch (e) {
        console.error(e);
        if (message.id != null) console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Cannot reach Obanto" } }));
      }
    };
    // Keep answering while one call waits for a person.
    const { name, arguments: input } = (message.params ?? {}) as Data;
    const done = answer();
    if (!waits(name, input)) await done;
  }
  await window?.stop();
  await following;
  return local?.close();
}
