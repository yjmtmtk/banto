import { SYSTEM_ACTOR } from "./actors.ts";
import { ASK, isExpression } from "./blueprint.ts";
import type { Copy } from "./copy.ts";
import type { Tx, WriteOptions } from "./change.ts";
import { Events, kindOfWhen } from "./events.ts";
import { ObantoError, fail } from "./errors.ts";
import { actorVar, type Scope, scope, sentVar, type Var } from "./expr.ts";
import { newId, sha256 } from "./ids.ts";
import { type Mark, wayOf } from "./inbox.ts";
import { canonical } from "./json.ts";
import type { Subject } from "./overlap.ts";
import type { Phones } from "./phones.ts";
import { RETRY_MS } from "./schedule.ts";
import { type Db, PAGE_MAX, type Params, type SqlValue } from "./sql.ts";
import { HOUR } from "./time.ts";
import type { Actor, Blueprint, Data, Job, Trigger } from "./types.ts";

/** Messages sent at the same time. */
const MESSAGE_BATCH = 20;

export type Make = (params: Params) => Scope;
/** What this needs of the workspace. */
export interface Sender {
  readonly db: Db;
  readonly blueprint: Blueprint;
  readonly base: string;
  readonly phones: Phones;
  readonly events: Events;
  readonly copy: Copy;
  time(): Date;
  runsWorkspace(actor: Actor): boolean;
  sign(text: string): string;
  evaluate(sources: string[], make: Make, record?: Subject): SqlValue[];
  holds(condition: string, make: Make, record?: Subject): boolean;
  /** The record and the input an entry of the blueprint calls its action with. */
  handed(trigger: Trigger & { id?: string }, make: Make, row?: Subject): { id?: string; input: Data };
  run(actor: Actor, input: Data, options: WriteOptions): Data;
  rowsFor(limited: Actor | null, collection: string, ids: string[]): { id: string; data: Data }[];
  titlesOf(reader: Actor | null, list: { collection: string; data: Data }[]): string[];
  /** Leaves a note for the AI under this name, or takes it away. */
  tell(about: string, text: string): void;
  settled(about: string): void;
  /** Starts a job that did not work again. false when there is nothing to start. */
  retryJob(name: string, job: Job): boolean;
  /** There is more to send than one round takes. */
  more(): void;
}

/** What is on its way to another service, or to a phone. */
export interface Message {
  id: string;
  hook: string;
  url: string;
  body: string;
  attempts: number;
}

/** What goes out to other services and what comes in from them: hooks and their messages, and the inbox. */
export class Post {
  private readonly home: Sender;
  constructor(home: Sender) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  /** Messages are queued in the same transaction as the change. There is never one without the other. */
  queue(tx: Pick<Tx, "events" | "now" | "actor" | "id">, ask?: Data) {
    const hooks = Object.entries(this.home.blueprint.hooks ?? {});
    if (!hooks.length) return;
    for (const { event, collection, record } of tx.events)
      for (const [name, hook] of hooks) {
        if (![hook.on].flat().includes(event)) continue;
        const target = collection && record ? { collection, id: record } : undefined;
        const make = (params: Params) =>
          scope({
            blueprint: this.home.blueprint, params, now: tx.now, vars: { actor: actorVar(tx.actor), ...(ask ? { ask: { ...ASK, value: ask } as Var } : {}) },
            ...(target ? { row: { collection: target.collection, alias: "r" } } : {}),
          });
        if (hook.when && !this.home.holds(hook.when, make, target)) continue;
        const fill = (value: unknown): unknown => {
          if (isExpression(value)) return this.home.evaluate([value.slice(1)], make, target)[0];
          if (Array.isArray(value)) return value.map(fill);
          if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
          return value;
        };
        const at = tx.now.toISOString();
        const body = hook.body === undefined
          ? { event, at, by: tx.actor.id, ...(target ? { collection, id: record } : {}), ...(ask ? { ask } : {}) }
          : fill(hook.body);
        this.db.all(
          "INSERT INTO outbox(id,at,hook,url,body,next_at,state,record) VALUES(?,?,?,?,?,?,?,?)",
          newId("msg", tx.now.getTime()), at, name, hook.url, JSON.stringify(body), at, this.home.copy.about ? "held" : "waiting", record ?? null,
        );
      }
  }

  /** What the receiver of one hook checks signatures with. Knowing it says nothing about the others, or about what the workspace signs for itself. */
  secretOf(hook: string): string {
    return `whs_${this.home.sign(`hook:${hook}`)}`;
  }

  due(): Message[] {
    // The next attempt is set when a message is taken, so delivery goes on after 2 minutes even if we stop halfway.
    const now = this.home.time();
    const due = this.db.tx(() =>
      this.db.all(
        `UPDATE outbox SET attempts = attempts + 1, next_at = ? WHERE id IN
          (SELECT id FROM outbox WHERE state = 'waiting' AND next_at <= ? ORDER BY next_at LIMIT ${MESSAGE_BATCH}) RETURNING id, hook, url, body, attempts`,
        new Date(now.getTime() + 120_000).toISOString(), now.toISOString(),
      ),
    );
    // More may be due already, and a notice to a person could stand behind a long import.
    if (due.length === MESSAGE_BATCH) this.home.more();
    return due.map((r) => ({ id: String(r.id), hook: String(r.hook), url: String(r.url), body: String(r.body), attempts: Number(r.attempts) }));
  }

  settle(id: string, attempts: number, error: string | null) {
    const wait = Math.min(30_000 * 4 ** (attempts - 1), 6 * HOUR);
    // Once it has arrived, nobody needs its words here. It could name anyone.
    if (error === null) this.db.all("UPDATE outbox SET state = 'sent', error = NULL, body = CASE WHEN hook = '' THEN body ELSE '' END WHERE id = ?", id);
    else if (attempts >= 8) this.db.tx(() => {
      const hook = String(this.db.all("UPDATE outbox SET state = 'failed', error = ? WHERE id = ? RETURNING hook", error, id)[0]?.hook ?? "");
      // When a service is gone, every message to it fails. That is said once, until one arrives again.
      if (hook && this.home.events.hears("work.fail") && this.db.all("SELECT state FROM outbox WHERE hook = ? AND state != 'waiting' AND id != ? ORDER BY id DESC LIMIT 1", hook, id)[0]?.state !== "failed") this.home.events.failed("hook", hook, id, error);
    });
    else this.db.all("UPDATE outbox SET next_at = ?, error = ? WHERE id = ?", new Date(this.home.time().getTime() + wait).toISOString(), error, id);
  }

  list(actor: Actor) {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not see the messages");
    const { jobs = {}, inbox = {}, when = {} } = this.home.blueprint;
    const bare = (row: Data) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
    return {
      messages: this.named(this.db.all("SELECT id, at, hook, record, state, attempts, next_at AS nextAt, error FROM outbox WHERE hook != '' AND state != 'held' ORDER BY id DESC LIMIT 100")),
      ...(this.home.copy.about ? { held: this.named(this.db.all("SELECT id, at, hook, record, body FROM outbox WHERE state = 'held' ORDER BY id DESC LIMIT 100")), aboutHeld: "Nothing leaves the copy of a trial. held is what would have been sent." } : {}),
      notices: this.db.all("SELECT id, at, member, title, text, state FROM notices WHERE title IS NOT NULL ORDER BY at DESC LIMIT 50"),
      phones: { turnOn: `${this.home.base}/notify`, on: this.db.all("SELECT member, label, at FROM devices ORDER BY at LIMIT 100") },
      ...(Object.keys(jobs).length ? { jobs: this.db.all("SELECT name, coalesce(own_at, next_at) AS nextAt, last_at AS lastAt, error FROM jobs ORDER BY name").map(bare) } : {}),
      ...(Object.keys(inbox).length ? {
        inbox: Object.entries(inbox).map(([name, { secret }]) => ({ name, url: `${this.home.base}/inbox/${name}`, ...(this.turnedAway.has(name) ? { lastRefused: this.turnedAway.get(name) } : {}), ...(this.hasSecret?.(secret.slice(1)) === false ? { missing: `The environment variable ${secret.slice(1)} is not set, so everything is refused` } : {}) })),
        received: this.db.all("SELECT id, name, at, state, attempts, next_at AS nextAt, error FROM inbox WHERE name NOT LIKE 'when:%' ORDER BY at DESC LIMIT 50").map(bare),
      } : {}),
      ...(Object.values(when).some((w) => ![null, "out"].includes(kindOfWhen(w))) ? {
        events: this.db.all("SELECT id, substr(name, 6) AS 'when', at, state, attempts, next_at AS nextAt, error FROM inbox WHERE name LIKE 'when:%' ORDER BY at DESC LIMIT 50").map(bare),
      } : {}),
    };
  }

  /** Messages with what the record they are about is called. */
  private named(rows: Data[]): Data[] {
    const open = new Set(rows.map((r) => r.record as string).filter(Boolean));
    const found: { collection: string; id: string; data: Data }[] = [];
    // The hook says only the id. One look by id into each collection, until all are found.
    for (const collection of Object.keys(this.home.blueprint.collections)) {
      if (!open.size) break;
      for (const row of this.home.rowsFor(null, collection, [...open])) if (open.delete(row.id)) found.push({ collection, ...row });
    }
    const titles = this.home.titlesOf(null, found);
    const known = new Map(found.map((r, i) => [r.id as unknown, { collection: r.collection, ...(titles[i] ? { title: titles[i] } : {}) }]));
    return rows.map(({ record, ...row }) => ({ ...row, ...(record ? { ...known.get(record), record } : {}) }));
  }

  /** The last notice each inbox refused, so that a wrong secret can be told from silence. Only in memory: anyone can send, and nothing of theirs is stored. */
  readonly turnedAway = new Map<string, { at: string; because: string }>();

  /** Says whether an environment variable is set. Its value is for the one who sends or checks. */
  hasSecret: ((name: string) => boolean) | null = null;

  /** Tries again at once what failed for good or waits for its next try. */
  retry(actor: Actor, id: string): Data {
    if (!this.home.runsWorkspace(actor)) fail("forbidden", "You may not see the messages");
    const now = this.home.time().toISOString();
    if (this.db.all("UPDATE outbox SET state = 'waiting', attempts = 0, next_at = ? WHERE id = ? AND state != 'sent' RETURNING id", now, id).length) return { id, message: "It goes out again now." };
    const told = this.db.all("SELECT member FROM notices WHERE id = ? AND title IS NOT NULL AND state != 'sent'", id)[0];
    if (told) {
      const state = this.db.tx(() => {
        this.db.all("DELETE FROM outbox WHERE state != 'sent' AND body = ?", JSON.stringify({ notice: id }));
        return this.home.phones.dispatch(id, String(told.member));
      });
      return { id, state, message: state === "nobody" ? this.home.phones.noPhone(String(told.member)) : "It goes out again now." };
    }
    const notice = this.db.all("UPDATE inbox SET state = 'waiting', attempts = 0, next_at = ? WHERE id = ? AND body IS NOT NULL RETURNING id", now, id)[0];
    const job = notice ? undefined : this.home.blueprint.jobs?.[id];
    if (job && this.home.retryJob(id, job)) {
      return { id, message: "It runs again within seconds. messages shows how it went." };
    }
    if (!notice) return fail("not_found", `Nothing that failed has the id "${id}"`, "messages lists what did.");
    return { id, ...this.take(id) };
  }

  /**
   * Takes in a notice that was proven to be genuine. It is kept before its action runs, so whatever goes wrong with the action, nothing is lost,
   * and the sender need not send it again. The same notice twice runs once.
   */
  receive(name: string, sent: Data, mark: Mark): Data {
    const inbox = this.home.blueprint.inbox?.[name] ?? fail("not_found", "There is nothing here");
    const way = wayOf(inbox);
    const list = way.each ? way.each.split(".").reduce<unknown>((v, key) => (v as Data | undefined)?.[key], sent) : [sent];
    if (!Array.isArray(list)) return fail("invalid", `There is no list ${way.each} in what was sent`);
    if (list.length > PAGE_MAX) return fail("too_large", `One notice can hold up to ${PAGE_MAX}`);
    const now = this.home.time();
    const count: Record<string, number> = {};
    const found = mark.id ?? sha256(canonical(sent));
    if (mark.proof) {
      const proof = `${name}:${mark.proof}`;
      this.db.all("INSERT OR IGNORE INTO proofs(id,notice,at) VALUES(?,?,?)", proof, found, now.toISOString());
      // Another Obanto that did send the same twice in one second sends it again, and signs the new time. Whoever only has a copy cannot.
      if (this.db.all("SELECT notice FROM proofs WHERE id = ?", proof)[0]!.notice !== found)
        return fail("conflict", "Exactly this was already sent under another id", "If it is new, sign and send it again.");
    }
    list.forEach((item: unknown, i) => {
      const make = this.sees(item, sent, now);
      const [fits, own] = this.home.evaluate([inbox.if ?? "true", way.once ?? "null"], make);
      let state = "ignored";
      if (fits === 1) {
        const key = own === null || own === undefined || own === "" ? `${found}${way.each ? `:${i}` : ""}` : String(own);
        const id = `${name}:${key.length > 100 ? sha256(key) : key}`;
        // Set for later in case we stop halfway.
        const fresh = this.db.all("INSERT OR IGNORE INTO inbox(id,name,at,body,state,next_at) VALUES(?,?,?,?,'waiting',?) RETURNING id", id, name, now.toISOString(), JSON.stringify(way.each ? [item, sent] : [item]), new Date(now.getTime() + RETRY_MS[0]!).toISOString());
        state = fresh.length ? String(this.take(id).state) : "again";
      }
      count[state] = (count[state] ?? 0) + 1;
    });
    return { received: list.length, ...count };
  }

  /** What was sent, by its own names, and as sent. when it is one of several. */
  private sees = (item: unknown, sent: unknown, now: Date) => (params: Params) => {
    const one = sentVar(item, params);
    return scope({ blueprint: this.home.blueprint, params, now, sent: one, vars: { sent: item === sent ? one : sentVar(sent, params) } });
  };

  /** Runs the action for one notice, of another service or of an event here. If it is refused, it tries again by itself for some hours, because what it is about may only come later. */
  private take(id: string): Data {
    const row = this.db.all("SELECT * FROM inbox WHERE id = ?", id)[0]!;
    const own = Events.nameOf(String(row.name));
    const name = own ?? String(row.name);
    const now = this.home.time();
    try {
      const [item, sent = item] = JSON.parse(String(row.body)) as unknown[];
      const call = own === null ? this.callOf(name, item, sent, now) : this.home.events.dueFor(own, item);
      if (!call) {
        this.db.all("DELETE FROM inbox WHERE id = ?", id);
        return { state: "ignored" };
      }
      const run = () => this.home.run(SYSTEM_ACTOR, { ...call }, { reason: `${own === null ? "Inbox" : "When"} ${name}`, requestId: `inbox:${id}` });
      const result = own === null ? run() : this.home.events.within(own, run);
      // What was in it is in the records now. Only the mark stays, to know a copy by.
      this.db.all("UPDATE inbox SET state = ?, body = NULL, error = NULL, next_at = NULL WHERE id = ?", result.state === "waiting" ? "asked" : "done", id);
      this.home.settled(`inbox_${id}`);
      return { state: result.state === "waiting" ? "asked" : "done" };
    } catch (e) {
      if (!(e instanceof ObantoError)) throw e;
      const attempts = Number(row.attempts) + 1;
      const wait = RETRY_MS[attempts - 1];
      const state = wait ? "waiting" : "failed";
      this.db.tx(() => {
        this.db.all("UPDATE inbox SET state = ?, error = ?, attempts = ?, next_at = ? WHERE id = ?", state, e.message, attempts, wait ? new Date(now.getTime() + wait).toISOString() : null, id);
        if (wait) return;
        this.home.tell(`inbox_${id}`, `${own === null ? `What came to the inbox ${name}` : `What set off ${name} in when`} at ${String(row.at)} could not be dealt with: ${e.message} Its id is ${id}. Once the cause is gone, retry runs it again.`);
        this.home.events.failed(own === null ? "inbox" : "when", name, id, e.message);
      });
      return { state, error: e.message };
    }
  }

  private callOf(name: string, item: unknown, sent: unknown, now: Date) {
    const inbox = this.home.blueprint.inbox?.[name] ?? fail("not_found", `The blueprint no longer has the inbox ${name}`);
    return { action: inbox.run, ...this.home.handed(inbox, this.sees(item, sent, now)) };
  }

  /** One notice that was refused and whose time to be tried again has come. */
  again(at: string): { when: number; run: () => number } | null {
    const row = this.db.all("SELECT id, next_at FROM inbox WHERE next_at <= ? ORDER BY next_at LIMIT 1", at)[0];
    return row ? { when: Date.parse(String(row.next_at)), run: () => (this.take(String(row.id)), 1) } : null;
  }
}
