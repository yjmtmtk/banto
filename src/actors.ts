import { type Voice, voice } from "./messages.ts";
import type { Actor } from "./types.ts";

/** Who does something, when it is nobody of the members, and what is said about them. */

export const PUBLIC: Actor = { id: "public", name: "Visitor", role: "public", kind: "public" };
/** Every role somebody has, the first one first. */
export const rolesOf = (actor: Actor): string[] => actor.roles ?? [actor.role];
/** The same somebody in these roles. */
export const playing = ({ roles: _, ...actor }: Actor, roles: string[]): Actor => ({ ...actor, role: roles[0]!, ...(roles.length > 1 ? { roles } : {}) });
/** The same somebody with another first role. */
export const leading = (actor: Actor, role: string): Actor => playing(actor, [role, ...rolesOf(actor).slice(1)]);
/**
 * Somebody in only those of their roles that pass by themselves, or null when none does. What takes two rights together, such as reading a record and
 * reading what others did with it, takes them in one role: two roles must not add up to what neither allows.
 */
export function within(actor: Actor, passes: (one: Actor) => boolean): Actor | null {
  const all = rolesOf(actor);
  if (all.length === 1) return passes(actor) ? actor : null;
  const some = all.filter((role) => passes(playing(actor, [role])));
  return some.length === all.length ? actor : some.length ? playing(actor, some) : null;
}
/** The language an error is written in: that of whoever reads the answer themself, else English. */
export const voiceOf = (actor: Actor | null) => (actor?.kind === "public" ? voice(actor.lang) : (english ??= voice("en")));
let english: Voice | undefined;
export const SYSTEM_ACTOR: Actor = { id: "system", name: "Scheduled job", role: "system", kind: "system" };
/** Whom a file belongs to that is being sent. */
export const sender = (actor: Actor) => (actor.kind === "public" ? "public" : actor.id);
/** Somebody, to be named in a link they make. What they may do is looked up when the link is used. */
export const whoText = ({ id, name, role, kind, app }: Actor) => Buffer.from(JSON.stringify({ id, name, role, kind, ...(app ? { app } : {}) })).toString("base64url");
export const whoOf = (text: string) => JSON.parse(Buffer.from(text, "base64url").toString()) as Actor;
/** Which conversation or program of theirs it is. */
export const workOf = (actor: Actor) => actor.work ?? actor.connection ?? null;

/** The name an app gives itself. People see it next to requests, so it gets no room to say more than a name. */
export const appName = (name: string) => name.replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/[^\p{L}\p{N} ._#-]/gu, "").trim().slice(0, 30);
