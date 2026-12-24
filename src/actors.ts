import { type Voice, voice } from "./messages.ts";
import type { Actor } from "./types.ts";

/** Who does something, when it is nobody of the members, and what is said about them. */

export const PUBLIC: Actor = { id: "public", name: "Visitor", role: "public", kind: "public" };
/** The language an error is written in: that of whoever reads the answer themself, else English. */
export const voiceOf = (actor: Actor | null) => (actor?.kind === "public" || actor?.onPage ? voice(actor.lang) : (english ??= voice("en")));
let english: Voice | undefined;
export const SYSTEM_ACTOR: Actor = { id: "system", name: "Scheduled job", role: "system", kind: "system" };
/** Whom a file belongs to that is being sent. */
export const sender = (actor: Actor) => (actor.kind === "public" ? "public" : actor.id);
/** Which conversation or program of theirs it is. */
export const workOf = (actor: Actor) => actor.work ?? actor.connection ?? null;

/** The name an app gives itself. People see it next to requests, so it gets no room to say more than a name. */
export const appName = (name: string) => name.replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[^\p{L}\p{N} ._#-]/gu, "").trim().slice(0, 30);
