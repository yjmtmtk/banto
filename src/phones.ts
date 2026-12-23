import { newId, newSecret, sha256 } from "./ids.ts";
import { type Messages, voice } from "./messages.ts";
import type { Device } from "./push.ts";
import type { Db } from "./sql.ts";
import type { Actor, Data } from "./types.ts";

/** A notice: its length, the lines of a list in it, and how many ring one person's phone in an hour. */
export const NOTICE_MAX = 10_000;
export const LINES_MAX = 50;
const NOTICES_AN_HOUR = 30;
/** Marks the notice that sums up those held back. No action can have this name. */
const SUM = "+held:";
/** The same for the one about requests that wait for this person. */
const ASKS = "+asks:";
const DAY = 86_400_000;

/** What decides who may answer a request, and what it is called. */
export type Waiting = { actor: Actor; op: string; subject: string[]; named: (string | null)[] | null };

/** What this needs of the workspace. */
export interface Home {
  readonly db: Db;
  readonly name: string;
  /** Its address, for links. */
  readonly base: string;
  time(): Date;
  member(id: string): Actor | null;
  /** The language of a member. */
  speaks(member: string): string;
  mayDecide(person: Actor, ask: Waiting): boolean;
  opName(op: string): string;
  /** Leaves a note for the AI under this name, or takes it away. */
  tell(about: string, text: string): void;
  settled(about: string): void;
  settleMessage(id: string, attempts: number, error: string | null): void;
}

/** The phones of people, and the notices on their way there. A notice is written in the transaction that causes it, so without the change there is none. */
export class Phones {
  private readonly home: Home;
  constructor(home: Home) {
    this.home = home;
  }

  leave(n: { member: string; title: string; text: string; hidden: boolean; once: string | null; records: string[]; tx: string | null }): string | null {
    const now = this.home.time();
    const at = now.toISOString();
    const recent = Number(this.home.db.all("SELECT count(*) n FROM notices WHERE member = ? AND at > ?", n.member, new Date(now.getTime() - 3_600_000).toISOString())[0]!.n);
    const id = newSecret("ntc");
    if (!this.home.db.all("INSERT OR IGNORE INTO notices(id,at,member,title,text,hidden,once,records,tx,state) VALUES(?,?,?,?,?,?,?,?,?,'waiting') RETURNING id", id, at, n.member, n.title, n.text, n.hidden ? 1 : 0, n.once, n.records.length ? JSON.stringify(n.records) : null, n.tx).length) return null;
    // A mistake in a condition should not ring a phone all night.
    if (recent >= NOTICES_AN_HOUR) {
      this.home.db.all("UPDATE notices SET state = 'held' WHERE id = ?", id);
      this.home.tell(`held_${n.member}`, `More than ${NOTICES_AN_HOUR} notices for ${n.member} came within an hour, so the rest go to the phone as one, with their titles. messages has them. Check the action that sends them.`);
      this.together(SUM, n.member, 60_000, 3_600_000);
      return "held";
    }
    return this.dispatch(id, n.member);
  }

  /** One notice for several things. It waits a little, so that it can count what is still coming, and leaves time since the last one. Its title is empty until it goes out. */
  private together(kind: string, member: string, wait: number, apart: number, since = this.home.time()) {
    if (!this.home.db.all("SELECT 1 FROM devices WHERE member = ? LIMIT 1", member).length) return;
    const now = this.home.time();
    const last = this.home.db.all("SELECT title, at FROM notices WHERE member = ? AND at > ? AND substr(once, 1, ?) = ? ORDER BY at DESC LIMIT 1", member, new Date(now.getTime() - 2 * DAY).toISOString(), kind.length, kind)[0];
    if (last?.title === "") return;
    const id = newSecret("ntc");
    this.home.db.all("INSERT INTO notices(id,at,member,title,text,hidden,once,state) VALUES(?,?,?,'','',0,?,'waiting')", id, since.toISOString(), member, `${kind}${id}`);
    this.dispatch(id, member, new Date(Math.max(now.getTime() + wait, last ? Date.parse(String(last.at)) + apart : 0)));
  }

  /** A request made in a conversation of the person is in front of them already. One made by a job, a visitor or somebody else is not. */
  ringFor(ask: Waiting, at: Date) {
    for (const { member } of this.home.db.all("SELECT DISTINCT member FROM devices")) {
      const person = this.home.member(String(member));
      if (person && this.unheard(person, ask)) this.together(ASKS, person.id, 10_000, 600_000, at);
    }
  }

  private unheard = (person: Actor, ask: Waiting) =>
    ask.actor.id !== person.id && ask.actor.role !== "banto" && this.home.mayDecide(person, ask);

  /** The requests that still wait for them since the notice was planned. With none left there is nothing to tell. */
  private asking(id: string, person: Actor, since: string) {
    const { t, all } = voice(this.home.speaks(person.id));
    const open = this.home.db.all("SELECT id, actor, op, subject, named FROM asks WHERE state = 'waiting' AND at >= ? ORDER BY id DESC LIMIT 100", since)
      .map((r) => ({ id: String(r.id), op: String(r.op), actor: JSON.parse(String(r.actor)) as Actor, subject: JSON.parse(String(r.subject)) as string[], named: r.named ? (JSON.parse(String(r.named)) as (string | null)[]) : null }))
      .filter((a) => this.unheard(person, a));
    if (!open.length) return this.home.db.all("DELETE FROM notices WHERE id = ?", id);
    const what = (a: (typeof open)[number]) => (a.op.startsWith("run.") ? this.home.opName(a.op) : (all[`op_${a.op}` as keyof Messages] ?? a.op));
    const from = (a: (typeof open)[number]) => (a.actor.kind === "person" || a.actor.kind === "agent" ? a.actor.name : "");
    const lines = open.slice(0, LINES_MAX).map((a) => [what(a), from(a)].filter(Boolean).join(" / "));
    const title = open.length === 1 ? t("noticeAsk", { what: what(open[0]!) }) : t("noticeAsks", { n: open.length });
    this.home.db.all("UPDATE notices SET title = ?, text = ?, records = ?, at = ? WHERE id = ?", title, open.length === 1 ? from(open[0]!) : lines.join("\n"), JSON.stringify(open.slice(0, LINES_MAX).map((a) => a.id)), this.home.time().toISOString(), id);
  }

  /** Counts what was held back, when the notice about it goes out. */
  private counted(id: string, member: string) {
    const now = this.home.time();
    const held = this.home.db.all("UPDATE notices SET state = 'summed' WHERE member = ? AND at > ? AND state = 'held' AND title IS NOT NULL RETURNING title, hidden, records", member, new Date(now.getTime() - DAY).toISOString());
    const lines = held.slice(0, LINES_MAX).map((r) => String(r.title));
    if (held.length > lines.length) lines.push(`+ ${held.length - lines.length}`);
    // It shows what they show, so it hides what they hide, and goes when their records are purged.
    const records = held.flatMap((r) => (r.records ? (JSON.parse(String(r.records)) as string[]) : []));
    this.home.db.all("UPDATE notices SET title = ?, text = ?, hidden = ?, records = ?, at = ? WHERE id = ?", voice(this.home.speaks(member)).t("noticeMore", { n: held.length }), lines.join("\n").slice(0, NOTICE_MAX), held.some((r) => r.hidden === 1) ? 1 : 0, JSON.stringify(records), now.toISOString(), id);
  }

  /** Queues a notice for each device of a member. */
  dispatch(id: string, member: string, when = this.home.time()): string {
    const at = this.home.time().toISOString();
    const devices = this.home.db.all("SELECT id FROM devices WHERE member = ?", member);
    for (const d of devices)
      this.home.db.all("INSERT INTO outbox(id,at,hook,url,body,next_at,state) VALUES(?,?,'',?,?,?,'waiting')", newId("msg", this.home.time().getTime()), at, `push:${String(d.id)}`, JSON.stringify({ notice: id }), when.toISOString());
    const state = devices.length ? "waiting" : "nobody";
    this.home.db.all("UPDATE notices SET state = ? WHERE id = ?", state, id);
    if (!devices.length) this.home.tell(`phone_${member}`, this.noPhone(member));
    return state;
  }

  noPhone = (member: string) => `Notices for ${member} reach no phone. They can open ${this.home.base}/notify on it and turn them on.`;

  /** The key for push services. Given one, keeps it unless there is one already. */
  pushKey(made?: string): string | null {
    if (made) this.home.db.all("INSERT OR IGNORE INTO meta(key,value) VALUES('push_key',?)", made);
    return (this.home.db.all("SELECT value FROM meta WHERE key = 'push_key'")[0]?.value as string | undefined) ?? null;
  }

  /** The person proved it is them on this device. secret is known to the device alone, and shows it its own notices. */
  addDevice(person: Actor, passkey: string, label: string, to: Omit<Device, "id">): string {
    const secret = newSecret("dev");
    this.home.db.tx(() => {
      this.home.db.all("DELETE FROM devices WHERE endpoint = ?", to.endpoint);
      this.home.db.all("INSERT INTO devices(id,member,passkey,label,at,endpoint,p256dh,auth) VALUES(?,?,?,?,?,?,?,?)", sha256(secret), person.id, passkey, label.slice(0, 80), this.home.time().toISOString(), to.endpoint, to.p256dh, to.auth);
      this.home.settled(`phone_${person.id}`);
    });
    return secret;
  }

  /** Whose device it is, while they are a member. */
  device(secret: string): { id: string; member: Actor } | null {
    const row = this.home.db.all("SELECT id, member FROM devices WHERE id = ?", sha256(secret))[0];
    const member = row ? this.home.member(String(row.member)) : null;
    return row && member ? { id: String(row.id), member } : null;
  }

  /** The browser may change where it takes messages. */
  moveDevice(id: string, to: Omit<Device, "id">) {
    this.home.db.tx(() => {
      this.home.db.all("DELETE FROM devices WHERE endpoint = ? AND id != ?", to.endpoint, id);
      this.home.db.all("UPDATE devices SET endpoint = ?, p256dh = ?, auth = ? WHERE id = ?", to.endpoint, to.p256dh, to.auth, id);
    });
  }
  dropDevice(id: string) {
    this.home.db.all("DELETE FROM devices WHERE id = ?", id);
  }

  /** The first notice, so that the person sees at once that it works. */
  greet(member: string, title: string) {
    this.home.db.tx(() => this.leave({ member, title, text: "", hidden: false, once: null, records: [], tx: null }));
  }

  /** about: it tells of several others, and asks are the requests it names. */
  notice(id: string): { member: string; title: string; text: string; at: string; hidden: boolean; about?: "asks" | "held"; asks: string[] } | null {
    const r = this.home.db.all("SELECT * FROM notices WHERE id = ? AND title IS NOT NULL", id)[0];
    return r ? { member: String(r.member), title: String(r.title), text: String(r.text), at: String(r.at), hidden: r.hidden === 1,
      ...(String(r.once ?? "").startsWith(ASKS) ? { about: "asks" as const } : String(r.once ?? "").startsWith(SUM) ? { about: "held" as const } : {}),
      asks: String(r.once ?? "").startsWith(ASKS) && r.records ? JSON.parse(String(r.records)) as string[] : [] } : null;
  }

  /** What to send where, for a queued notice. null when the device, the member or the text is gone meanwhile. */
  toDevice(message: { url: string; body: string }): { device: Device; message: string } | null {
    const id = String((JSON.parse(message.body) as Data).notice);
    const row = this.home.db.all("SELECT * FROM devices WHERE id = ?", message.url.slice(5))[0];
    let notice = this.notice(id);
    if (notice?.title === "" && notice.about) {
      const { member, at, about } = notice;
      const person = this.home.member(member);
      if (person) this.home.db.tx(() => void (about === "asks" ? this.asking(id, person, at) : this.counted(id, member)));
      notice = this.notice(id);
    }
    if (!row || !notice || row.member !== notice.member || !this.home.member(notice.member)) return null;
    const title = notice.hidden ? voice(this.home.speaks(notice.member)).t("noticeHidden", { workspace: this.home.name }) : notice.title;
    // The whole message must stay under 4 KB. The page shows the rest.
    const body = notice.hidden ? "" : notice.text.length > 700 ? `${notice.text.slice(0, 700)}…` : notice.text;
    return {
      device: { id: String(row.id), endpoint: String(row.endpoint), p256dh: String(row.p256dh), auth: String(row.auth) },
      // Safari shows this form without a script. The script for other browsers reads it too.
      message: JSON.stringify({ web_push: 8030, notification: { title, body, tag: id, navigate: `${this.home.base}${notice.asks.length === 1 ? `/ask/${notice.asks[0]}` : `/notify?id=${id}`}` } }),
    };
  }

  /** There is nothing left to say, such as after a purge. The device stays. */
  dropMessage(id: string) {
    this.home.db.all("DELETE FROM outbox WHERE id = ?", id);
  }

  /** gone: the device takes nothing any more, because the person turned notices off there or it was stopped here. */
  settleNotice(message: { id: string; url: string; body: string; attempts: number }, error: string | null, gone = false) {
    this.home.db.tx(() => {
      const idOf = (body: unknown) => String((JSON.parse(String(body)) as Data).notice);
      let over = [idOf(message.body)];
      if (gone) {
        over = this.home.db.all("DELETE FROM outbox WHERE url = ? AND state = 'waiting' RETURNING body", message.url).map((r) => idOf(r.body));
        const lost = this.home.db.all("DELETE FROM devices WHERE id = ? RETURNING member, label", message.url.slice(5))[0];
        if (lost) this.home.tell(`phone_${String(lost.member)}`, `The ${String(lost.label)} of ${String(lost.member)} takes no notices any more. ${this.home.db.all("SELECT 1 FROM devices WHERE member = ?", lost.member!).length ? "Another of theirs still does." : `They can open ${this.home.base}/notify on it to turn them on again. messages has what did not arrive.`}`);
      } else this.home.settleMessage(message.id, message.attempts, error);
      if (error === null) return void this.home.db.all("UPDATE notices SET state = 'sent' WHERE id = ?", over[0]!);
      for (const id of over) {
        // Another device of theirs may still get it.
        if (this.home.db.all("SELECT 1 FROM outbox WHERE state = 'waiting' AND body = ? LIMIT 1", JSON.stringify({ notice: id })).length) continue;
        const failed = this.home.db.all("UPDATE notices SET state = 'failed' WHERE id = ? AND state = 'waiting' RETURNING member", id)[0];
        if (failed && !gone) this.home.tell(`notice_${String(failed.member)}`, `A notice for ${String(failed.member)} did not reach their phone (${error}). messages has it, and retry sends it again.`);
      }
    });
  }
}
