import type { About, Erased, Guest, Part } from "./copy.ts";
import { fail, ObantoError } from "./errors.ts";
import type { Actor, Data } from "./types.ts";
import { opOf } from "./changes.ts";
import { voice } from "./messages.ts";
import { callAndWait, linked } from "./ops.ts";
import type { Pages } from "./pages.ts";
import { shown } from "./person.ts";
import type { Proof } from "./change.ts";
import type { SqlRow } from "./sql.ts";
import type { Workspace } from "./workspace.ts";

type Heard =
  | { do: "begin"; about: About; base: string; blueprint: SqlRow; members: SqlRow[] }
  | { do: "make" | "build" | "ready" | "blueprint" }
  | { do: "take"; parts: Part[]; late?: boolean }
  | { do: "until"; until: string }
  | { do: "erase"; list: Erased[] }
  | { do: "call"; guest: Guest; op: string; input: Data; tool: boolean; base: string }
  | { do: "shown"; guest?: Guest; id: string; lang: string | null }
  | { do: "pressable"; guest: Guest; id: string }
  | { do: "decide"; guest: Guest; input: Data; proof: Proof }
  | { do: "waits"; guest: Guest };

/** What a copy for a trial does when the real workspace speaks to it. Nobody else can. Whoever runs a copy hands over what comes in here, and sends back what this gives. */
export async function hear(workspace: Workspace, message: string, languages: Pages["languages"]): Promise<string> {
  const heard = JSON.parse(message) as Heard;
  if (heard.do !== "begin" && !workspace.copy.about) return JSON.stringify({ gone: true });
  const reader = "guest" in heard ? heard.guest?.who : undefined;
  const at = workspace.time().toISOString();
  const before = reader ? workspace.reads.stops(reader.id) : {};
  let answer: Data;
  try {
    answer = await does(workspace, heard, languages);
  } catch (e) {
    if (!(e instanceof ObantoError)) throw e;
    answer = { error: { ...e.toJSON().error, say: e.say } };
  }
  if (!reader) return JSON.stringify(answer);
  const after = workspace.reads.stops(reader.id);
  return JSON.stringify({ ...answer, read: workspace.reads.from(reader.id, at), stopped: Object.keys(after).filter((c) => after[c]! > (before[c] ?? 0)) });
}

async function does(workspace: Workspace, m: Heard, languages: Pages["languages"]): Promise<Data> {
  const { copy, requests, stacks } = workspace;
  const as = (guest: Guest): Actor => copy.guest(guest) ?? fail("forbidden", "You have no role in the trial", "Whoever runs the workspace can give you one there.");
  switch (m.do) {
    case "begin": return copy.begin(m.about, m.base, m.blueprint, m.members), {};
    case "make": return copy.make(), {};
    case "take": return copy.take(m.parts, m.late === true), {};
    case "build": return { more: copy.build() };
    case "ready": return copy.ready(), {};
    case "until": return copy.until(m.until), {};
    case "erase": return copy.erase(m.list), {};
    case "blueprint": return copy.rules();
    case "call": {
      const result = (await callAndWait(workspace, as(m.guest), m.op, m.input, m.tool)) as Data;
      return { answer: linked(result, m.base) };
    }
    case "shown": {
      const person = m.guest ? as(m.guest) : null;
      return { answer: await stacks.reaching(() => shown(workspace, m.id, person, voice(m.lang, languages))) };
    }
    case "pressable": {
      const person = as(m.guest);
      return { answer: !!person.connection && requests.pressable(m.id, person, person.connection) };
    }
    case "decide": return { answer: await stacks.reaching(() => requests.decide(as(m.guest), m.input, m.proof)) };
    case "waits": return { answer: requests.forPersonOf(as(m.guest)).map((c) => ({ id: c.id, op: opOf(c), name: workspace.opName(opOf(c)), from: c.asker!.name })) };
  }
}
