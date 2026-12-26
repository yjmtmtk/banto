import { actorVar, scope, type Scope, type Var } from "./expr.ts";
import type { Make } from "./post.ts";
import type { Subject } from "./overlap.ts";
import type { Db, Params } from "./sql.ts";
import { duration } from "./time.ts";
import type { Actor, Blueprint, Data, Field, Trigger, When } from "./types.ts";

/**
 * What can set off an action beside a change to a record. Each event is one line of KINDS, and what an expression may ask about it is in happened.
 * There are two sorts. What is about to go out (records exported, a file opened) comes first and can still be stopped: when the action is refused,
 * nothing goes out. Everything else has happened by the time anyone hears of it. It is written down in the same transaction, like a notice from another
 * service, and its action runs right after. A refusal then takes nothing back; it is tried again, and a note says so in the end.
 */

const [text, number, yes, moment]: Field[] = [{ type: "text" }, { type: "number" }, { type: "boolean" }, { type: "datetime" }];
const roles: Field = { type: "select", options: [], multiple: true };

interface Kind {
  /** Its events. Those of a collection stand behind its name, the others behind the name of the kind. */
  events: string[];
  /** The events are about a collection, as in customers.export. */
  within?: true;
  /** Of these, the ones about one record, whose fields have their names. */
  record?: string[];
  fields: Record<string, Field>;
}
export const KINDS = {
  out: {
    events: ["export", "open"], within: true, record: ["open"],
    fields: { how: text!, from: text!, where: text!, search: text!, columns: text!, rows: number!, file: text!, name: text!, field: text!, app: text!, reason: text!, link: yes! },
  },
  ask: {
    events: ["ask.decline", "ask.wait"],
    fields: { change: text!, what: text!, collection: text!, record: text!, title: text!, reason: text!, by: text!, byName: text!, approver: text!, since: moment!, url: text!, decidedBy: text!, note: text! },
  },
  reading: { events: ["read_much"], within: true, fields: { member: text!, name: text!, ai: yes!, app: text!, from: text!, records: number!, limit: number!, stopped: yes!, day: { type: "date" } } },
  work: { events: ["work.fail"], fields: { kind: text!, name: text!, error: text!, id: text! } },
  member: { events: ["member.join", "member.leave", "member.change"], fields: { member: text!, name: text!, kind: text!, role: text!, roles, before: roles, by: text! } },
} satisfies Record<string, Kind>;
type KindName = keyof typeof KINDS;
const kinds: Record<KindName, Kind> = KINDS;

/** What an event of the blueprint is: its kind and, for one about a collection, which. null for a change to a record, and for what does not exist. */
export function eventOf(event: string): { kind: KindName; collection?: string; record: boolean } | null {
  const [head, verb, more] = event.split(".");
  for (const [name, kind] of Object.entries(kinds) as [KindName, Kind][])
    if (kind.within ? kind.events.includes(verb!) && more === undefined : kind.events.includes(event)) return { kind: name, ...(kind.within ? { collection: head! } : {}), record: !!kind.record?.includes(verb!) };
  return null;
}
/** Of what kind the events of an entry of when are. A valid one has events of one kind. */
export const kindOfWhen = (when: When): KindName | null => eventOf(String([when.on].flat()[0]))?.kind ?? null;
/** Whether it takes down what goes out. */
export const watchesOut = (when: When) => kindOfWhen(when) === "out";
/** What an expression can use as happened. */
export const happenedVar = (kind: KindName, value: Data = {}): Var => ({ kind: "value", value, fields: kinds[kind].fields });
/** How changes are named in the journal that something going out set off. */
export const OUT = kinds.out.events;
/** What stands before the name of an entry of when among the notices of other services. No inbox can be called so. */
const OWN = "when:";

/** What this needs of the workspace. */
export interface Scene {
  readonly db: Db;
  readonly blueprint: Blueprint;
  time(): Date;
  asNow(who: Actor): Actor | null;
  count(actor: Actor, collection: string, where?: string): number;
  holds(condition: string, make: Make, record?: Subject): boolean;
  /** The record and the input an entry of the blueprint calls its action with. */
  handed(trigger: Trigger & { id?: string }, make: Make, row?: Subject): { id?: string; input: Data };
  /** Runs these actions in one change, without asking anybody. */
  aside(actor: Actor, op: string, reason: string | null, calls: (now: Date) => Call[]): void;
  /** What there is to say of a request, asked for the round-th time, while it waits or once it was answered. */
  toldOf(change: string, round: number, waiting: boolean): Data | null;
}
export interface Call { action: string; id?: string; input: Data }
interface Going { event: string; happened: Data; row?: { collection: string; id: string } }
interface Kept { event: string; happened: Data }

export class Events {
  private readonly home: Scene;
  constructor(home: Scene) {
    this.home = home;
  }
  /** The kind whose action runs now. What it does sets off nothing of the same kind, or a failure that is told of by failing would never end. */
  private during: KindName | null = null;

  private listening = (event: string) => Object.entries(this.home.blueprint.when ?? {}).filter(([, w]) => [w.on].flat().includes(event));
  hears = (event: string) => this.listening(event).length > 0;

  // ---- What has happened ----

  /**
   * Writes down that something happened, for each entry of when that listens. Belongs into the transaction in which it happens. key tells two such
   * events apart, and the same one never counts twice.
   */
  happened(event: string, key: string, happened: Data) {
    const now = this.home.time();
    if (this.during === eventOf(event)!.kind) return;
    for (const [name, when] of this.listening(event)) {
      const due = new Date(now.getTime() + (when.after ? duration(when.after)! : 0)).toISOString();
      const kept: Kept = { event, happened };
      this.home.db.all("INSERT OR IGNORE INTO inbox(id,name,at,body,state,next_at) VALUES(?,?,?,?,'waiting',?)", `${OWN}${name}:${key}`, `${OWN}${name}`, now.toISOString(), JSON.stringify([kept]), due);
    }
  }

  /** The name of the entry of when that such a row in the inbox is for. null for a notice of another service. */
  static nameOf = (row: string) => (row.startsWith(OWN) ? row.slice(OWN.length) : null);

  /** What the entry has to do about it now. null when it no longer concerns it: the request was answered, the blueprint changed, or its if says no. */
  dueFor(name: string, kept: unknown): Call | null {
    const { event, happened: given } = kept as Kept;
    const when = this.home.blueprint.when?.[name];
    if (!when || ![when.on].flat().includes(event)) return null;
    const { kind } = eventOf(event)!;
    const happened = kind === "ask" ? this.home.toldOf(String(given.change), Number(given.round), event === "ask.wait") : given;
    if (!happened) return null;
    const make = this.over(happened, kind, this.home.time());
    if (when.if && !this.home.holds(when.if, make)) return null;
    return { action: when.run, ...this.home.handed(when, make) };
  }

  /** Runs what an entry of when does. */
  within<T>(name: string, run: () => T): T {
    const when = this.home.blueprint.when?.[name];
    this.during = when ? kindOfWhen(when) : null;
    try {
      return run();
    } finally {
      this.during = null;
    }
  }

  /** Work that nobody watches did not go through, and is given up or, a job, tried again later. */
  failed(kind: "job" | "hook" | "inbox" | "when", name: string, id: string, error: string) {
    const when = kind === "when" ? this.home.blueprint.when?.[name] : undefined;
    if (when && kindOfWhen(when) === "work") return;
    this.happened("work.fail", `${kind}:${id}:${this.home.time().toISOString()}`, { kind, name, id, error });
  }

  private over = (happened: Data, kind: KindName, now: Date, more: Partial<Scope> = {}, vars: Record<string, Var> = {}) => (params: Params) =>
    scope({ blueprint: this.home.blueprint, params, now, vars: { happened: happenedVar(kind, happened), ...vars }, ...more });

  // ---- What is about to go out ----

  /**
   * Records go out as a file. Columns read through a reference take from the collection it leads to as well. This is at the moment the content is sent, not
   * when a link to it is made. Reading in a conversation or a program is not an export: see reads.ts.
   */
  exporting(actor: Actor, query: Data, { how = "csv", link = false, reason = null }: { how?: "csv" | "dump"; link?: boolean; reason?: string | null } = {}) {
    const from = String(query.collection);
    const columns = Object.values((query.columns ?? {}) as Record<string, string>);
    const fields = this.home.blueprint.collections[from]!.fields;
    const through = columns.flatMap((c) => {
      const field = c.includes(".") ? fields[c.split(".")[0]!] : undefined;
      return field?.type === "ref" ? [field.to] : [];
    });
    const heard = [...new Set([from, ...through])].filter((c) => this.hears(`${c}.export`));
    if (!heard.length) return;
    const happened = {
      how, from, where: query.where, search: query.search, columns: columns.join(", ") || null, app: actor.app, reason, link,
      // Counting what a search finds would mean finding all of it.
      rows: query.search ? null : this.home.count(actor, from, query.where as string | undefined),
    };
    this.before(actor, reason, heard.map((c) => ({ event: `${c}.export`, happened })));
  }

  /** The content of a file goes out. What visitors may open is open to all, and browsers keep it, so taking that down would say nothing. */
  opening(actor: Actor, file: { id: string; name: string }, { link, at }: { link: boolean; at?: { collection: string; record: string; field: string } }) {
    if (actor.kind === "public") return;
    const heard = Object.keys(this.home.blueprint.collections).filter((c) => this.hears(`${c}.open`));
    if (!heard.length) return;
    // Of several records with the same file one is enough: it is one file that goes out.
    const places = at ? [at].filter((p) => heard.includes(p.collection)) : heard.flatMap((collection) =>
      this.home.db.all("SELECT record, field FROM links WHERE file = ? AND collection = ? AND field NOT LIKE '~%' LIMIT 1", file.id, collection).map((l) => ({ collection, record: String(l.record), field: String(l.field) })));
    if (!places.length) return;
    this.before(link ? (this.home.asNow(actor) ?? actor) : actor, null, places.map(({ collection, record, field }) => ({
      event: `${collection}.open`, row: { collection, id: record }, happened: { how: "file", from: collection, file: file.id, name: file.name, field, app: actor.app, link },
    })));
  }

  private before(actor: Actor, reason: string | null, all: Going[]) {
    this.home.aside(actor, all[0]!.event.split(".")[1]!, reason, (now) => all.flatMap(({ event, happened, row }) => {
      const make = this.over(happened, "out", now, row ? { row: { collection: row.collection, alias: "r" } } : {}, { actor: actorVar(actor) });
      return this.listening(event).flatMap(([, when]) => {
        if (when.if && !this.home.holds(when.if, make, row)) return [];
        const { id, input } = this.home.handed(when, make, row);
        const target = when.id ? id : row?.id;
        return [{ action: when.run, ...(this.home.blueprint.actions![when.run]!.on && target ? { id: target } : {}), input }];
      });
    }));
  }
}
