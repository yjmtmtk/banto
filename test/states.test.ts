import assert from "node:assert/strict";
import { test } from "node:test";
import { STATES } from "../src/changes.ts";
import { ObantoError } from "../src/errors.ts";
import type { Actor, Data } from "../src/types.ts";
import { dice } from "./dice.ts";
import { as, banto, inUse, open, owner, refuses } from "./helpers.ts";

/**
 * Several people and an AI put changes together, ask, answer, plan, take back and undo in any order, also with pages they opened long ago, while others write
 * beside them. Whatever happens, three things have to hold: a change is done once at most, what needs a person is never done without one, and what a person
 * approved is what they saw, and nothing else. The test only reads the journal and what the page showed. It knows nothing of how the engine keeps a change.
 */
const COUNT = Number(process.env.STATES ?? 100);
const STEPS = 70;

const blueprint = {
  name: "States",
  collections: {
    items: { fields: { name: { type: "text" }, note: { type: "text" } } },
    moves: { fields: { item: { type: "ref", to: "items" }, by: { type: "number" }, note: { type: "text" } } },
  },
  // More than 10 needs a person. What a move notes was read when it happens, so an answer to what was there before does not fit any more.
  actions: { move: { on: "items", ask: "input.by > 10", input: { by: { type: "number", required: true } }, steps: [{ create: "moves", set: { item: "=target.id", by: "=input.by", note: "=target.note" } }] } },
  roles: { staff: { can: { items: { read: true, update: true }, moves: { read: true } }, run: { move: true }, undo: true }, head: { can: { items: true, moves: true }, run: { move: true }, approve: true, undo: true } },
};
interface Seen { id: string; round: number; moves: string[]; due: string | null }

test("made-up lives of changes: done once, never without the yes they need, and only as it was shown", () => {
  const met = new Map<string, number>();
  const count = (what: string) => void met.set(what, (met.get(what) ?? 0) + 1);
  for (let seed = 1; seed <= COUNT; seed++) {
    const { one, upTo, chance } = dice(seed);
    const s = open(blueprint);
    const [ann, bob, hal] = [s.member("ann", "staff"), s.member("bob", "staff"), s.member("hal", "head")];
    inUse(s.workspace);
    const helper: Actor = { ...as("staff", "ann", "agent"), app: "AI" };
    const all = [ann, bob, hal, helper, banto, owner];
    const items = s.do(owner, "create", { collection: "items", records: [{ name: "a" }, { name: "b" }, { name: "c" }] }).ids as string[];
    const known: string[] = [];
    /** Pages somebody opened, now or long ago. */
    const pages: Seen[] = [];
    /** What a person said yes to, for a later time. */
    const promised = new Map<string, string[]>();
    const did = new Set<string>();
    let last = Number(s.db.all("SELECT max(seq) n FROM journal")[0]!.n);

    const says = (list: Data[]) => list.filter((r) => r.collection === "moves" && (r.after as Data | null)).map((r) => `${String((r.after as Data).item)} ${String((r.after as Data).by)} ${String((r.after as Data).note ?? "")}`).sort();
    const look = (id: string) => {
      const c = s.workspace.requests.slip(id, owner);
      if (c.state === "waiting") pages.push({ id, round: c.round, moves: says(c.changes as Data[]), due: s.workspace.changes.one(id).due });
    };
    const step = () => (chance(0.7) ? { op: "move", id: one(items), input: undefined, by: one([1, 5, 50, 90]) } : { op: "update", collection: "items", id: one(items), data: { note: `n${upTo(5)}` } });
    const tidy = ({ input: _, ...rest }: Data) => rest;

    for (let i = 0; i < STEPS; i++) {
      const who = one(all);
      const open = s.db.all("SELECT id FROM changes WHERE finished_at IS NULL ORDER BY n DESC LIMIT 3").map((r) => String(r.id));
      const id = open.length && chance(0.7) ? one(open) : known.length ? one(known.slice(-6)) : "tx_none";
      const page = pages.length ? (chance(0.6) ? pages.at(-1)! : one(pages.slice(-5))) : null;
      const later = new Date(s.clock.now.getTime() + 3_600_000 * (1 + upTo(3))).toISOString();
      const [what, run]: [string, (() => Data) | null] = one([
        ["move", () => s.do(who, "move", { id: one(items), by: one([1, 5, 50]) })],
        ["prepare", () => s.do(who, "prepare", { steps: [step(), step()].slice(upTo(2)).map(tidy) })],
        ["prepare more", () => s.do(who, "prepare", { change: id, ...(chance(0.3) ? { drop: [1] } : { steps: [tidy(step())] }) })],
        ["release", () => s.do(who, "release", { change: id })], ["release", () => s.do(who, "release", { change: id })],
        ["release later", () => s.do(who, "release", { change: id, at: later })], ["release later", () => s.do(who, "release", { change: id, at: later })],
        ["withdraw", () => s.do(who, "withdraw", { change: id })],
        ["look", () => (look(id), {})],
        ["approve", page && (() => s.do(who, "decide", { change: page.id, round: page.round, approve: true }))],
        ["approve", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: true }))],
        ["approve", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: true }))],
        ["approve", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: true }))],
        ["approve", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: true }))],
        ["approve", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: true }))],
        ["decline", page && (() => s.do(one([owner, hal]), "decide", { change: page.id, round: page.round, approve: false }))],
        ["decline", page && (() => s.do(who, "decide", { change: page.id, round: page.round, approve: false }))],
        ["undo", () => s.do(who, "undo", { change: id, ...(chance(0.5) ? { leaveChanged: true } : {}) })],
        ["write beside", () => s.do(who, "update", { collection: "items", id: one(items), data: { note: `n${upTo(5)}` } })],
        ["time", () => { s.advance(3_600_000 * (1 + upTo(2))); s.workspace.tick(); return {}; }],
      ] as [string, (() => Data) | null][]);
      if (!run) continue;
      const about = `seed ${seed}, step ${i}, ${what} by ${who.id} (${who.kind}), change ${page && /approve|decline/.test(what) ? page.id : id}`;
      let answer: Data | null = null;
      try {
        answer = run();
        count(what);
      } catch (e) {
        if (!(e instanceof ObantoError) || e.code === "internal") throw e;
      }
      if (typeof answer?.change === "string") {
        known.push(answer.change);
        if (answer.state === "waiting") { count("asked"); if (chance(0.8)) look(answer.change); }
      }
      if (what === "approve" && answer?.state === "planned") promised.set(page!.id, page!.moves);

      const rows = s.db.all("SELECT * FROM journal WHERE seq > ? ORDER BY seq", last).map((r) => ({ ...r, tx: String(r.tx), after: r.after ? (JSON.parse(String(r.after)) as Data) : null, before: r.before }));
      last = Math.max(last, ...rows.map((r) => Number((r as Data).seq)));
      const real = rows.filter((r) => (r as Data).collection);
      for (const tx of new Set(real.map((r) => r.tx))) {
        assert.ok(!did.has(tx), `${about}: ${tx} was done twice`);
        did.add(tx);
        const mine = real.filter((r) => r.tx === tx) as unknown as Data[];
        const made = says(mine);
        const [{ approver, actor, op }] = mine as [Data];
        if (op === "undo") continue;
        // The owner and the head may do it without asking, the AI of either may not.
        const free = mine[0]!.agent === 0 || mine[0]!.agent === null ? ["owner", "hal"].includes(String(actor)) : false;
        if (made.some((m) => Number(m.split(" ")[1]) > 10)) assert.ok(approver || free, `${about}: ${made.join()} was done with nobody's yes`);
        if (what === "approve" && answer) {
          assert.deepEqual([tx, made], [page!.id, page!.moves], `${about}: not what the page showed`);
          count("done with a yes");
        } else if (approver) {
          assert.equal(what, "time", `${about}: done with a yes nobody gave now`);
          assert.deepEqual(made, promised.get(tx), `${about}: not what was promised for later`);
          count("done later with a yes");
        }
      }
      if (what === "look" || what === "decline" || what === "withdraw" || what.startsWith("prepare") || !answer) if (what !== "time") assert.deepEqual(real.map((r) => r.tx), [], `${about}: something was written`);
      if (what === "approve" && answer) assert.ok(["done", "planned"].includes(String(answer.state)), about);
      if (what === "time") assert.equal(s.db.all("SELECT 1 FROM changes WHERE state = 'waiting' AND due <= ?", s.clock.now.toISOString()).length, 0, `${about}: it still asks about a time that has passed`);
      // Every state is one of ours, and what is over is not open.
      for (const c of s.db.all("SELECT state, finished_at, round, asker FROM changes"))
        assert.equal((c.round === 0 || c.asker !== null) && (STATES as readonly string[]).includes(String(c.state)) && (c.finished_at === null) === ["prepared", "waiting", "planned", "running"].includes(String(c.state)), true, about);
    }
  }
  for (const what of ["asked", "done with a yes", "done later with a yes", "approve", "decline", "withdraw", "release later", "undo", "prepare more"])
    assert.ok((met.get(what) ?? 0) >= COUNT / 50, `${what} came up only ${met.get(what) ?? 0} times: ${JSON.stringify([...met])}`);
});

test("a page that was opened before the question changed answers nothing", () => {
  const s = open(blueprint);
  const [ann, hal] = [s.member("ann", "staff"), s.member("hal", "head")];
  inUse(s.workspace);
  const [a, b] = s.do(owner, "create", { collection: "items", records: [{ name: "a" }, { name: "b" }] }).ids;
  const { change } = s.do(ann, "prepare", { steps: [{ op: "move", id: a, by: 50 }] });
  assert.equal(s.do(ann, "release", { change }).state, "waiting");
  const more = s.do(ann, "prepare", { change, steps: [{ op: "move", id: b, by: 90 }] });
  assert.match(more.unasked, /release it again/);
  refuses("conflict", () => s.do(hal, "decide", { change, approve: true }), /already decided/);
  s.do(ann, "release", { change });
  refuses("conflict", () => s.do(hal, "decide", { change, approve: true }), /asked again/);
  refuses("conflict", () => s.do(hal, "decide", { change, round: 1, approve: false }), /asked again/);
  assert.equal(s.do(hal, "changes", { change }).round, 2);
  assert.equal(s.do(hal, "decide", { change, round: 2, approve: true }).state, "done");
  assert.equal(s.do(owner, "summarize", { collection: "moves" }).rows[0].count, 2);
  // It was one change, and one undo takes it back and prepares it again.
  const back = s.do(owner, "undo", { change });
  assert.equal(s.do(owner, "changes", { change }).undoneBy, back.change);
  assert.deepEqual([s.do(ann, "changes", { change: back.preparedAgain }).state, s.do(ann, "changes", { change: back.preparedAgain }).steps.length], ["prepared", 2]);
});

test("a question about a time ends when that time comes, and a name asks and unplans nothing", () => {
  const s = open(blueprint);
  const [ann, hal] = [s.member("ann", "staff"), s.member("hal", "head")];
  inUse(s.workspace);
  const a = s.do(owner, "create", { collection: "items", data: { name: "a" } }).record.id;
  const at = () => new Date(s.clock.now.getTime() + 3_600_000).toISOString();
  const { change, steps } = s.do(ann, "prepare", { steps: [{ op: "move", id: a, by: 50 }] });
  assert.deepEqual([steps[0].op, steps[0].id, steps[0].input], ["move", a, { by: 50 }]);
  s.do(ann, "release", { change, at: at() });
  assert.equal(s.do(ann, "prepare", { change, name: "late" }).state, "waiting");
  assert.deepEqual(s.do(ann, "changes").changes[0].steps[0], { n: 1, op: "move", id: a, input: { by: 50 } });
  // Whoever comes a moment too late, before anything looked at the clock, hears why.
  s.advance(3_600_001);
  refuses("conflict", () => s.do(hal, "decide", { change, approve: true }), /has passed/);
  s.do(ann, "release", { change, at: at() });
  s.advance(3_600_001);
  s.workspace.tick();
  const now = s.do(ann, "changes", { change });
  assert.deepEqual([now.state, now.last, now.name], ["prepared", "failed", "late"]);
  assert.match(now.failed, /Nobody approved it before/);
  assert.equal((s.workspace.requests.slip(change, hal) as Data).state, "failed");
  assert.match(s.do(ann, "catch_up").notes[0].text, /late.*can be released now/);
  assert.equal(s.workspace.nextWake(), null);
  // Planned, it stays planned under another name.
  s.do(owner, "release", { change, at: at() });
  assert.equal(s.do(owner, "prepare", { change, name: "later" }).state, "planned");
});

test("everybody finds what they did, and nothing of what others did", () => {
  const s = open(blueprint);
  const [ann, bob, hal] = [s.member("ann", "staff"), s.member("bob", "staff"), s.member("hal", "head")];
  inUse(s.workspace);
  const a = s.do(owner, "create", { collection: "items", data: { name: "a" } }).record.id;
  const own = s.do(ann, "update", { collection: "items", id: a, data: { note: "x" } }).change;
  const other = s.do(bob, "update", { collection: "items", id: a, data: { note: "y" } }).change;
  assert.deepEqual(s.do(ann, "changes").changes.map((c: Data) => c.change), [own]);
  assert.deepEqual([s.do(ann, "changes", { change: own }).state, s.do(ann, "changes", { by: "ann" }).changes.length, s.do(ann, "changes", { by: "bob" }).changes.length], ["done", 1, 0]);
  refuses("not_found", () => s.do(ann, "changes", { change: other }));
  // Whoever decides goes on seeing what was decided.
  const asked = s.do(ann, "move", { id: a, by: 50 }).change;
  s.do(hal, "decide", { change: asked, approve: true });
  assert.deepEqual([ann, hal, bob].map((who) => s.do(who, "changes", { state: "done" }).changes.some((c: Data) => c.change === asked)), [true, true, false]);
  // What came to nothing is not something others use.
  const idle = s.do(ann, "update", { collection: "items", id: a, data: { note: "y" } }).change;
  if (idle) refuses("refused", () => s.do(owner, "undo", { change: idle }), /wrote nothing|as it was/);
});
