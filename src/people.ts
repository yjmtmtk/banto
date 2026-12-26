import { appName, PUBLIC, rolesOf, SYSTEM_ACTOR } from "./actors.ts";
import { SESSION, SESSION_MAX } from "./blueprint.ts";
import type { Tx } from "./change.ts";
import { fail, failTo } from "./errors.ts";
import type { Events } from "./events.ts";
import { column, table } from "./expr.ts";
import { newId, newSecret, sha256 } from "./ids.ts";
import { alike } from "./json.ts";
import { grantOf, runOf, VERBS } from "./rights.ts";
import { type Db, recall, remember } from "./sql.ts";
import { comesBack, ended, holdsNow, inEffect, lasting, nextTurn, said, spansFor, spansOf, stored } from "./terms.ts";
import { DAY, duration } from "./time.ts";
import type { Actor, Blueprint, Data, Kind, Role } from "./types.ts";

const MEMBER_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const INVITE_MAX = 20;
/** How long a sign-in to an app lasts unless it says otherwise. */
const APP_STAY = "1d";

/** The roles that come with every workspace. */
const RUNS = ["owner", "banto"];
const having = (roles: string[]) => ({ role: roles[0]!, ...(roles.length > 1 ? { roles } : {}) });

/** What this needs of the workspace. */
export interface House {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly zone: string;
  time(): Date;
  begin(actor: Actor, op: string, reason?: string | null, approver?: string | null): Tx;
  commit(tx: Tx): void;
  roles(actor: Actor): Role[];
  runsWorkspace(actor: Actor): boolean;
  readonly events: Events;
}

/** What a change of people adds to: the notes in the journal. */
type Noted = Pick<Tx, "notes" | "now" | "id" | "actor">;

/** Members, their keys and devices, and which conversations of theirs are open. Who may change them is decided by the workspace. */
export class People {
  private readonly home: House;
  constructor(home: House) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  private get at() {
    return this.home.time().toISOString();
  }

  /** Somebody with the roles they have at this moment. Without any, because they ended or have yet to begin, they are out like somebody who was stopped. */
  member(id: string, as?: Kind): Actor | null {
    const r = this.db.all("SELECT * FROM members WHERE id = ? AND disabled = 0", id)[0];
    const roles = r ? inEffect(spansOf(r), this.at) : [];
    return r && roles.length ? { id: String(r.id), name: String(r.name), ...having(roles), kind: as ?? (String(r.kind) as Kind) } : null;
  }

  /** Somebody who is in, or will be. They can be invited and register a device before their first day. all are the roles they have or will have. */
  private expected(id: string): { who: Actor; all: string[] } | null {
    const r = this.db.all("SELECT * FROM members WHERE id = ? AND disabled = 0", id)[0];
    const spans = r ? spansOf(r) : [];
    return r && lasting(spans, this.at) ? { who: { id: String(r.id), name: String(r.name), role: "", kind: String(r.kind) as Kind }, all: spans.filter((s) => !ended(s, this.at)).map((s) => s.role) } : null;
  }

  /** From when on somebody has a role again that they had then. null when nothing says so. The AI of an owner has what the owner has. */
  back(who: Actor): string | null {
    const r = this.db.all("SELECT * FROM members WHERE id = ? AND disabled = 0", who.id)[0];
    const had = rolesOf(who);
    return r ? comesBack(spansOf(r), had.includes("banto") ? [...had, "owner"] : had, this.at, this.home.zone) : null;
  }

  /** Why somebody who asked for something, or prepared it, cannot have it done now. */
  out(who: Actor): string {
    const back = this.back(who);
    return back ? `is away until ${back}` : "is no longer a member of this workspace";
  }

  /** The people with these ids or in these roles at this moment, each once. */
  among(ids: string[], roles: string[]): { id: string; phone: boolean }[] {
    const wanted = "IN (SELECT value FROM json_each(?2))";
    return this.db.all(
      `SELECT id, EXISTS (SELECT 1 FROM devices WHERE member = m.id) AS phone FROM members m WHERE disabled = 0 AND kind = 'person'
        AND ((id IN (SELECT value FROM json_each(?1)) AND (role != '' OR ${holdsNow("?3")})) OR role ${wanted} OR EXISTS (SELECT 1 FROM json_each(m.roles) j WHERE j.value ${wanted}) OR ${holdsNow("?3", wanted)})
       ORDER BY created_at LIMIT 200`, JSON.stringify(ids), JSON.stringify(roles), this.at).map((r) => ({ id: String(r.id), phone: r.phone === 1 }));
  }

  /** Every role that somebody has or will have. */
  rolesGiven(): Set<string> {
    return new Set(this.db.all("SELECT role FROM members UNION SELECT value FROM members, json_each(members.roles) UNION SELECT t.value->>0 FROM members, json_each(members.terms) t WHERE t.value->>2 IS NULL OR t.value->>2 > ?", this.at).map((r) => String(r.role)));
  }

  /**
   * Says that roles began or ended since it was last asked: in the journal, and to when. The roles themselves hold and end by the clock, whether this runs
   * or not.
   */
  turn() {
    const now = this.home.time();
    const at = now.toISOString();
    for (const row of this.db.all("SELECT * FROM members WHERE turns_at <= ?", at))
      this.db.tx(() => {
        const spans = spansOf(row);
        this.db.all("UPDATE members SET turns_at = ? WHERE id = ?", nextTurn(spans, at), row.id!);
        if (row.disabled) return;
        const [before, after] = [this.lastTold(row), inEffect(spans, at)];
        if (alike(before, after)) return;
        const tx = this.home.begin(SYSTEM_ACTOR, "member_term");
        const member = { id: String(row.id), name: String(row.name), role: after[0] ?? null, ...(after.length > 1 ? { roles: after } : {}), ...said(spans, this.home.zone), kind: String(row.kind) };
        tx.notes.push({ member });
        this.tell(tx, member, before, after);
        this.home.commit(tx);
      });
  }

  /** The roles somebody had when that was last said. A turn since may still wait to be noticed. */
  private lastTold(row: Data): string[] {
    const { at } = this;
    return inEffect(spansOf(row), row.turns_at && String(row.turns_at) <= at ? new Date(Date.parse(String(row.turns_at)) - 1).toISOString() : at);
  }

  /** Lets when hear of it that somebody has other roles than before. Somebody who was out and is in again has joined again. */
  private tell(tx: Noted, { id, name, kind }: { id: string; name: string; kind: string }, before: string[], roles: string[]) {
    const event = !before.length ? "join" : !roles.length ? "leave" : "change";
    // Of somebody who is out, the roles are those they had.
    const shown = roles.length ? roles : before;
    if (!alike([...before].sort(), [...roles].sort())) this.home.events.happened(`member.${event}`, `${tx.id}:${id}`, { member: id, name, kind, role: shown[0], roles: shown, before, by: tx.actor.id });
  }

  list(actor: Actor) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not see the members");
    const keys = this.db.all(`SELECT id, member, label, scope, created_at, expires_at, revoked_at FROM keys
      UNION ALL SELECT id, member, label, 'device', created_at, NULL, NULL FROM passkeys ORDER BY created_at`);
    return {
      members: this.db.all("SELECT * FROM members ORDER BY created_at, id").map((m) => ({
        id: m.id, name: m.name, ...this.nowAndThen(m), kind: m.kind, ...(m.disabled ? { disabled: true } : {}),
        keys: keys.filter((k) => k.member === m.id).map((k) => ({
          id: k.id, label: k.label, scope: k.scope, createdAt: k.created_at,
          ...(k.expires_at ? { expiresAt: k.expires_at } : {}), ...(k.revoked_at ? { revokedAt: k.revoked_at } : {}),
        })),
      })),
    };
  }

  /** The roles somebody has now, and the terms of those that begin or end. role is null while they have none. */
  private nowAndThen(row: Data): Data {
    const spans = spansOf(row);
    const roles = inEffect(spans, this.at);
    return { ...(roles.length ? having(roles) : { role: null }), ...said(spans, this.home.zone) };
  }

  save(tx: Noted, input: Data): Data {
    const member = this.put(tx, input);
    tx.notes.push({ member });
    return { member, ...(member.kind === "person" && !member.disabled ? this.unnamed(member.id) : {}) };
  }

  /**
   * A role may only reach records through one that names the member, such as staff.account == actor.id. Until that one does, the
   * member sees nothing, and nobody would know why.
   */
  unnamed(id: string): { attention?: string[] } {
    const { collections } = this.home.blueprint;
    const all = this.expected(id)?.all;
    const wheres = this.home.roles(all ? { ...PUBLIC, ...having(all) } : PUBLIC).flatMap((role) => [
      ...Object.keys(role.can ?? {}).flatMap((c) => VERBS.map((v) => [c, grantOf(role, c, v)?.where] as const)),
      ...Object.keys(role.run ?? {}).map((a) => [this.home.blueprint.actions?.[a]?.on ?? "", runOf(role, a)?.where] as const),
    ]);
    const missing = new Set<string>();
    for (const [from, where] of wheres)
      for (const [, path] of (where ?? "").matchAll(/(?<![\w.])([A-Za-z_][\w.]*)\s*==\s*actor\.id\b/g)) {
        const steps = path!.split(".");
        const last = steps.pop()!;
        const place = steps.reduce<string | undefined>((c, step) => {
          const field = c === undefined ? undefined : collections[c]?.fields[step];
          return field?.type === "ref" ? field.to : undefined;
        }, from);
        const field = place === undefined ? undefined : collections[place]?.fields[last];
        // A task may have nobody yet. Someone's own record is what is looked for: it is reached through a reference, or there is one for each.
        if (field?.type !== "member" || !(steps.length || field.unique)) continue;
        if (!this.db.all(`SELECT 1 FROM ${table(place!)} r WHERE r.deleted_at IS NULL AND ${column(this.home.blueprint, place!, "r", last)} = ? LIMIT 1`, id).length) missing.add(`${place}.${last}`);
      }
    return missing.size ? { attention: [...missing].map((at) => `The role of "${id}" depends on ${at}, and no record there names "${id}" yet, so they will not see what is theirs. Create that record, or set ${at} to "${id}" on the one that is them.`) } : {};
  }

  /** One person, or several with one approval. Each gets a link of their own. */
  invite(tx: Noted, input: Data): Data {
    const people = input.people as Data[] | undefined;
    if (!people) return input.member === undefined ? fail("invalid", "invite needs member, or people") : this.inviteOne(tx, input);
    if (input.member !== undefined || input.name !== undefined || input.role !== undefined || input.roles !== undefined || input.terms !== undefined) return fail("invalid", "Send either member or people");
    if (!people.length || people.length > INVITE_MAX) return fail("invalid", `people takes 1 to ${INVITE_MAX}`);
    if (people.some((p) => typeof p?.member !== "string") || new Set(people.map((p) => p.member)).size < people.length) return fail("invalid", "Each of people needs a member of its own");
    return { people: people.map((p) => this.inviteOne(tx, p)) };
  }

  private inviteOne(tx: Noted, input: Data): Data {
    const id = String(input.member);
    const about = () => this.unnamed(id);
    const there = this.db.all("SELECT 1 FROM members WHERE id = ?", id).length > 0;
    if (there && (input.name !== undefined || input.role !== undefined || input.roles !== undefined || input.terms !== undefined)) return fail("refused", `"${id}" is already a member`, "For another person choose another id. To invite this one again, send only member. To change them, use save_member.");
    if (!there && input.role === undefined && input.roles === undefined) return fail("refused", `There is no member "${id}"`, "For someone new, send name and role, or roles, too.");
    if (!there) this.put(tx, { id, name: input.name, role: input.role, roles: input.roles, terms: input.terms, kind: "person" });
    const { who: member, all = [] } = this.expected(id) ?? {};
    if (member?.kind !== "person") return fail("refused", "Only a person who has not been stopped, and whose roles have not all ended, can be invited", "To let somebody back in, use save_member first. An AI or a program gets a key with issue_key.");
    const label = (role: string) => this.home.blueprint.roles?.[role]?.label ?? role;
    const { terms } = said(spansOf(this.db.all("SELECT * FROM members WHERE id = ?", id)[0]!), this.home.zone);
    const key = this.newKey(member.id, "invitation", "join", 3);
    tx.notes.push({ invited: key.id, member: member.id, name: member.name, role: [...new Set(all)].map(label).join(", "), ...(terms ? { terms: [...new Set(all)].flatMap((role) => [terms[role] ?? {}].flat().map((term) => ({ role: label(role), ...term }))) } : {}), ...(there ? {} : { added: true }) });
    return { ...key, member: member.id, name: member.name, invite: true, ...about() };
  }

  private put(tx: Noted | null, input: Data) {
    const id = String(input.id);
    if (!MEMBER_ID.test(id) || ["public", "system"].includes(id)) fail("invalid", "A member id uses lowercase letters, digits, - and _, up to 40 characters");
    const old = this.db.all("SELECT * FROM members WHERE id = ?", id)[0];
    if (input.role !== undefined && input.roles !== undefined) fail("invalid", "Send either role or roles", "Either one replaces every role the member has.");
    const was = old ? spansOf(old) : [];
    const given = (input.roles as unknown[] | undefined) ?? (input.role === undefined && old ? was.map((s) => s.role) : [input.role ?? ""]);
    // Whoever runs the workspace does so first of all, whatever groups they are in.
    const roles = [...new Set(given.map(String))].sort((a, b) => Number(RUNS.includes(b)) - Number(RUNS.includes(a)));
    const role = roles[0] ?? "";
    const kind = String(input.kind ?? old?.kind ?? "person");
    const disabled = input.disabled ?? Boolean(old?.disabled);
    if (!["person", "agent"].includes(kind)) fail("invalid", "kind is person, or agent for an AI or a program");
    const unknown = roles.length ? roles.find((r) => !RUNS.includes(r) && !Object.hasOwn(this.home.blueprint.roles ?? {}, r)) : "";
    if (unknown !== undefined)
      fail("invalid", `There is no role "${unknown}"`, `Roles you can use: ${["owner", "banto", ...Object.keys(this.home.blueprint.roles ?? {})].join(", ")}`);
    if (RUNS.includes(roles[1] ?? "")) fail("invalid", "Nobody is owner and banto at once");
    if (role === "owner" && kind === "agent") fail("invalid", "An AI cannot be owner", "The role of the AI that runs the workspace is banto.");
    const now = this.home.time();
    const spans = spansFor(roles, input.role !== undefined || input.roles !== undefined, was, input.terms, this.home.zone, now);
    const member = { id, name: String(input.name ?? old?.name ?? id).slice(0, 100), ...having(roles), ...said(spans, this.home.zone), kind, disabled: disabled === true };
    const row = stored(spans, now.toISOString());
    this.db.all(
      `INSERT INTO members(id,name,role,roles,terms,turns_at,kind,disabled,created_at) VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, roles=excluded.roles, terms=excluded.terms, turns_at=excluded.turns_at, kind=excluded.kind, disabled=excluded.disabled`,
      id, member.name, row.role, row.roles, row.terms, row.turnsAt, kind, member.disabled ? 1 : 0, now.toISOString(),
    );
    if (!this.db.all("SELECT 1 FROM members WHERE role = 'owner' AND disabled = 0").length)
      fail("refused", "This would leave the workspace without an owner", "One owner has to stay who was not stopped and whose role has no end.");
    if (tx) this.tell(tx, member, old && !old.disabled ? this.lastTold(old) : [], member.disabled ? [] : inEffect(spans, now.toISOString()));
    return member;
  }

  issue(tx: Noted, input: Data): Data {
    const days = input.days === undefined ? null : Number(input.days);
    const key = this.newKey(String(input.member), (input.label as string) ?? null, "all", days);
    tx.notes.push({ issuedKey: key.id, member: input.member });
    return { ...key, message: "This key is shown only now." };
  }

  newKey(member: string, label: string | null, scope: "all" | "mcp" | "cli" | "join" | "dashboard" | `app:${string}`, days: number | null) {
    if (!this.expected(member)) return fail("not_found", `There is no member "${member}"`, "One who was stopped, or whose roles have all ended, gets no key.");
    const id = newId("key", this.home.time().getTime());
    const secret = newSecret("obnt");
    const now = this.home.time();
    this.db.all(
      "INSERT INTO keys(id,member,hash,label,scope,created_at,expires_at) VALUES(?,?,?,?,?,?,?)",
      id, member, sha256(secret), label, scope, now.toISOString(),
      days === null ? null : new Date(now.getTime() + days * DAY).toISOString(),
    );
    return { id, key: secret };
  }

  /** An AI gives back the key it got through a sign-in. Whoever holds the key may end it; other keys are left alone. */
  endKey(secret: string) {
    const row = this.db.all("UPDATE keys SET revoked_at = ? WHERE hash = ? AND (scope IN ('mcp', 'cli', 'dashboard') OR scope LIKE 'app:%') AND revoked_at IS NULL RETURNING id", this.home.time().toISOString(), sha256(secret))[0];
    if (row) this.db.all("DELETE FROM sessions WHERE connection = ?", String(row.id));
  }

  /** Keys and registered devices are both stopped here. */
  revoke(tx: Noted, input: Data): Data {
    const id = String(input.id);
    const row = this.db.all("UPDATE keys SET revoked_at = coalesce(revoked_at, ?) WHERE id = ? RETURNING member", this.home.time().toISOString(), id)[0]
    const device = row ? undefined : this.db.all("DELETE FROM passkeys WHERE id = ? RETURNING member, created_at", id)[0];
    if (device) {
      this.db.all("DELETE FROM devices WHERE passkey = ?", id);
      // Nobody kept which device a dashboard was opened with either.
      this.db.all("UPDATE keys SET revoked_at = ? WHERE member = ? AND scope = 'dashboard' AND revoked_at IS NULL", this.home.time().toISOString(), device.member!);
    }
    const member = (row ?? device)?.member;
    if (member === undefined) return fail("not_found", `There is no key "${id}"`);
    // Nobody kept which device opened a conversation, so all of this person start again with a device.
    this.db.all("DELETE FROM sessions WHERE connection = ?1 OR member = ?2", id, device ? member : null);
    tx.notes.push({ revokedKey: id, member });
    const left = device ? this.db.all("SELECT id, label FROM keys WHERE member = ? AND scope IN ('mcp', 'cli') AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND created_at >= ? ORDER BY created_at DESC LIMIT 50", member, tx.now.toISOString(), device.created_at!) : [];
    return { revoked: id, ...(left.length ? { connections: left, message: "The AI connections in connections were made since this device was registered, and keep working. If the device was lost or taken, stop the ones that were on it with revoke_key." } : {}) };
  }

  /** Registered devices (passkeys). site is where it was registered; it does not work once the workspace has moved. */
  addPasskey(member: Actor, passkey: { id: string; publicKey: string; site: string; label: string }, invite: string) {
    if (member.kind !== "person") return fail("forbidden", "Only a person can register a device");
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM passkeys WHERE id = ?", passkey.id).length) failTo("joinedAlready", "refused", "This device is already registered");
      this.db.all("INSERT INTO passkeys(id,member,public_key,site,label,created_at) VALUES(?,?,?,?,?,?)",
        passkey.id, member.id, passkey.publicKey, passkey.site, passkey.label.slice(0, 80), this.home.time().toISOString());
      // An invitation works once.
      this.db.all("UPDATE keys SET revoked_at = ? WHERE hash = ? AND scope = 'join'", this.home.time().toISOString(), sha256(invite));
      // The first device ends every other link that was made to register it. They are still in conversations.
      if (this.db.all("SELECT 1 FROM passkeys WHERE member = ? LIMIT 2", member.id).length === 1) this.db.all("UPDATE keys SET revoked_at = ? WHERE member = ? AND scope = 'join' AND revoked_at IS NULL", this.home.time().toISOString(), member.id);
      return { registered: member.name };
    });
  }

  passkey(id: string, site: string): { publicKey: string; actor: Actor } | null {
    const row = this.db.all("SELECT member, public_key FROM passkeys WHERE id = ? AND site = ?", id, site)[0];
    const actor = row ? this.member(String(row.member)) : null;
    return row && actor ? { publicKey: String(row.public_key), actor } : null;
  }

  /** Whether a device is somebody's who may not come in now. */
  shutOut(id: string, site: string): boolean {
    return !this.passkey(id, site) && this.db.all("SELECT 1 FROM passkeys WHERE id = ? AND site = ?", id, site).length > 0;
  }

  passkeysOf(member: string, site: string): number {
    return Number(this.db.all("SELECT count(*) n FROM passkeys WHERE member = ? AND site = ?", member, site)[0]!.n);
  }

  /** The first owner, whom the AI of the workspace itself works for. */
  owner(): Actor {
    return this.member(String(this.db.all("SELECT id FROM members WHERE role = 'owner' AND disabled = 0 ORDER BY created_at LIMIT 1")[0]?.id)) ?? fail("refused", "This workspace is not open yet");
  }

  /** Whoever runs the server can let the owner back in, by setting a secret there. Each secret works once. */
  recovering(secret: string): Actor {
    if (recall(this.db, "recovered") === sha256(secret)) failTo("recovered", "unauthorized", "This recovery secret was already used");
    return this.owner();
  }
  recovered(secret: string) {
    remember(this.db, "recovered", sha256(secret));
  }

  hasPasskeys(site: string) {
    return this.db.all("SELECT 1 FROM passkeys WHERE site = ? LIMIT 1", site).length > 0;
  }

  /** The key decides who it is. What a request says about itself does not count. */
  authenticate(secret: string): { actor: Actor; scope: string } {
    const row = this.db.all("SELECT id, member, scope, label FROM keys WHERE hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)", sha256(secret), this.home.time().toISOString())[0];
    // An invitation opens nothing but the registration of a device, and that before the first day too.
    const actor = row ? (row.scope === "join" ? this.expected(String(row.member))?.who : this.member(String(row.member))) : null;
    const app = String(row?.scope).startsWith("app:") ? String(row!.scope).slice(4) : null;
    // An app that was taken out of the blueprint, or from this role, is out at once.
    if (!row || !actor || (app !== null && !this.mayEnter(actor, app))) return failTo("badKey", "unauthorized", "This key does not work", "Check that it is right and has not expired.");
    if (app !== null) return { actor: { ...actor, connection: String(row.id), app: appName(this.home.blueprint.apps![app]!.label ?? app) }, scope: String(row.scope) };
    return { actor: { ...actor, connection: String(row.id), ...(row.label ? { app: appName(String(row.label).replace(/ ?[(（]MCP[)）]$/, "")) } : {}) }, scope: String(row.scope) };
  }

  /** Whether this person may sign in to an app made elsewhere. */
  mayEnter(actor: Actor, app: string): boolean {
    const own = Object.hasOwn(this.home.blueprint.apps ?? {}, app) ? this.home.blueprint.apps![app]! : null;
    return !!own && actor.kind === "person" && (actor.role === "owner" || !own.roles || rolesOf(actor).some((role) => own.roles!.includes(role)));
  }
  /** The key an app gets for somebody who signed in to it. Those that ended are of no more use to anyone. */
  appKey(member: string, app: string) {
    const ms = duration(this.home.blueprint.apps![app]!.stay ?? APP_STAY)!;
    this.db.all("DELETE FROM keys WHERE member = ? AND scope LIKE 'app:%' AND expires_at < ?", member, this.home.time().toISOString());
    return { ...this.newKey(member, app, `app:${app}`, ms / DAY), seconds: Math.floor(ms / 1000) };
  }
  /** The key that signs who somebody is. Given one, keeps it unless there is one already. */
  signKey(made?: string): string | null {
    if (made) this.db.all("INSERT OR IGNORE INTO meta(key,value) VALUES('sign_key',?)", made);
    return recall(this.db, "sign_key");
  }

  /** Makes the keys of the owner and banto, once. */
  open(owner = "Owner"): { owner: string; banto: string; invite: string } {
    return this.db.tx(() => {
      if (this.db.all("SELECT 1 FROM members LIMIT 1").length) fail("refused", "This workspace is already open");
      this.put(null, { id: "owner", name: owner, role: "owner", kind: "person" });
      this.put(null, { id: "banto", name: "Banto", role: "banto", kind: "agent" });
      return { owner: this.newKey("owner", "first key", "all", null).key, banto: this.newKey("banto", "first key", "all", null).key, invite: this.newKey("owner", "first invitation", "join", 3).key };
    });
  }

  get isOpen() {
    return this.db.all("SELECT 1 FROM members LIMIT 1").length > 0;
  }

  /** Whether a device check opened this connection. It belongs to the connection, not the person. The length is counted when read, so making it shorter works at once. */
  sessionOf(connection: string | undefined): { member: string; until: string } | null {
    const row = connection ? this.db.all("SELECT member, proven_at, answered_at FROM sessions WHERE connection = ?", connection)[0] : undefined;
    if (!row) return null;
    const until = Math.min(Date.parse(String(row.answered_at)) + this.sessionMs, Date.parse(String(row.proven_at)) + duration(this.home.blueprint.sessionMax ?? SESSION_MAX)!);
    return until > this.home.time().getTime() ? { member: String(row.member), until: new Date(until).toISOString() } : null;
  }

  get sessionMs(): number {
    return Math.min(duration(this.home.blueprint.session ?? SESSION)!, duration(this.home.blueprint.sessionMax ?? SESSION_MAX)!);
  }

  get sessionText(): string {
    const { session = SESSION, sessionMax = SESSION_MAX } = this.home.blueprint;
    return duration(session)! <= duration(sessionMax)! ? session : sessionMax;
  }

  /** The language a member last used on our pages. A confirmation inside a conversation has no browser to ask. */
  speaks(member: string, accept?: string | null): string {
    if (accept) this.db.all("UPDATE members SET lang = ?1 WHERE id = ?2 AND lang IS NOT ?1", accept.slice(0, 200), member);
    return String(this.db.all("SELECT lang FROM members WHERE id = ?", member)[0]?.lang ?? "");
  }

  /** Lets a connection answer in the conversation for a while, only if the device and the connection belong to the same person. */
  startSession(person: Actor, connection: string, member: string) {
    if (person.kind !== "person" || person.id !== member || !this.sessionMs || this.keptInFile(connection)) return;
    const now = this.home.time();
    const at = now.toISOString();
    this.db.tx(() => {
      this.db.all("INSERT INTO sessions(connection,member,proven_at,answered_at) VALUES(?1,?2,?3,?3) ON CONFLICT(connection) DO UPDATE SET member = ?2, proven_at = ?3, answered_at = ?3", connection, member, at);
      this.db.all("INSERT INTO journal(tx,at,actor,op,after,proof) VALUES(?,?,?,'start_session',?,'faceId')", newId("tx", now.getTime()), at, member, JSON.stringify({ connection }));
    });
  }

  /** The command line keeps its key in a file the AI can read, so an answer over that connection proves nothing. */
  keptInFile(connection: string): boolean {
    return this.db.all("SELECT 1 FROM keys WHERE id = ? AND scope = 'cli'", connection).length > 0;
  }

  /** The person answered in the conversation. Only this extends the time, never what the AI does. */
  answered(connection: string) {
    this.db.all("UPDATE sessions SET answered_at = ? WHERE connection = ?", this.home.time().toISOString(), connection);
  }

  /** The id of the person someone works for: their own, and for the AI of the workspace itself the owner. What belongs to a person is looked up by this. */
  personOf(actor: Actor): string {
    return actor.role === "banto" && this.member(actor.id)?.kind === "agent" ? this.owner().id : actor.id;
  }

  /** Closes every open connection of the person, the dashboard too. It only makes things stricter, so an AI may do it. */
  endSession(actor: Actor): Data {
    return this.db.tx(() => {
      const ended = this.db.all("DELETE FROM sessions WHERE member IN (?, ?) RETURNING connection", actor.id, this.personOf(actor)).length;
      const now = this.home.time();
      if (ended) this.db.all("INSERT INTO journal(tx,at,actor,op,after,agent) VALUES(?,?,?,'end_session',?,?)", newId("tx", now.getTime()), now.toISOString(), actor.id, JSON.stringify({ ended }), actor.kind === "agent" ? 1 : null);
      return { ended, message: "The next confirmation starts with the person's device." };
    });
  }
}
