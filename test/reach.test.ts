import assert from "node:assert/strict";
import { test } from "node:test";
import { STATES } from "../src/changes.ts";
import { csvStream } from "../src/imports.ts";
import { available, call, callAndWait, type Op } from "../src/ops.ts";
import type { Blobs } from "../src/store.ts";
import type { Data } from "../src/types.ts";
import { as, banto, inUse, open, owner } from "./helpers.ts";

/**
 * Everything the role may not read holds a word that begins with hush. The test calls every operation the role has, with every argument
 * it knows a value for, and looks for that word in the answers and in the errors. A new argument without a value here fails the test,
 * so that whoever adds one says what to try. No list of places has to be kept for this.
 */
const me = as("staff", "me");
const colleague = as("staff", "colleague");

async function world({ journal, own, approve = false }: { journal: boolean; own: boolean; approve?: boolean }) {
  const mine = own ? { where: "mine == actor.id" } : {};
  const s = open({
    name: "x", plugins: { view: {} },
    collections: {
      jobs: {
        sort: "-cost",
        fields: {
          title: { type: "text" }, secret: { type: "text" }, note: { type: "text" }, cost: { type: "number" }, code: { type: "text", unique: true }, mine: { type: "member" },
          lines: { type: "list", fields: { what: { type: "text" } } }, person: { type: "ref", to: "people" }, doc: { type: "file", label: "hushLabel" }, picture: { type: "file" },
          both: { type: "formula", expr: "note & secret" }, last: { type: "rollup", from: "vault", via: "job", op: "max", field: "name" }, twin: { type: "ref", to: "twins", match: "word == this.secret", make: true },
        },
        rules: [{ check: "note != 'bad'", message: "No" }],
        lock: { when: "code == 'shut'", with: ["vault.job"], except: ["cost"] },
      },
      people: {
        fields: { name: { type: "text" }, state: { type: "text" }, from: { type: "date" }, to: { type: "date" } },
        noOverlap: [{ by: ["state"], from: "from", to: "to", message: "Taken" }],
      },
      vault: { fields: { name: { type: "text" }, job: { type: "ref", to: "jobs" } } },
      twins: { fields: { word: { type: "text", unique: true, pattern: "^((?!hushOdd).)*$" }, jobs: { type: "rollup", from: "jobs", via: "twin", op: "count" } } },
    },
    actions: {
      touch: { on: "jobs", input: { words: { type: "text" } }, steps: [{ set: { note: "=input.words", title: "=title & '!'" } }, { create: "vault", set: { name: "=target.secret", job: "=target.id" }, as: "kept" }] },
      ring: { on: "jobs", steps: [{ set: { note: "rung" } }, { tell: "owner", title: "=secret" }] },
      costly: { on: "jobs", ask: "cost > 0", steps: [{ set: { cost: "=cost + 1" } }] },
      filed: { input: { person: { type: "ref", to: "people" } }, steps: [{ create: "vault", set: { name: "=input.person.name" } }] },
    },
    when: { moved: { on: "people.update", run: "filed", input: { person: "=id" } } },
    roles: {
      staff: {
        can: {
          jobs: { create: { fields: ["note", "secret", "code", "person", "mine", "picture"] }, read: { fields: ["note", "mine", "person", "code", "picture"], ...mine }, update: { fields: ["note", "secret", "title", "cost", "person", "mine"], ...mine }, delete: Object.keys(mine).length ? mine : true },
          people: { create: { fields: ["name", "state", "from", "to"] }, read: { fields: ["state"] }, update: { fields: ["state", "name", "from", "to"] }, free: true },
        },
        run: { touch: true, ring: true, costly: true }, approve, journal, undo: true, upload: true,
      },
    },
  });
  for (const id of ["me", "colleague", "boss"]) s.member(id, "staff");
  const kept = new Map<string, Uint8Array>();
  s.workspace.shelf.places = [{ name: "own", get: async (id: string) => kept.get(id) ?? null } as unknown as Blobs];
  const file = (id: string, name: string, by = owner, content = "x") => {
    kept.set(id, new TextEncoder().encode(content));
    s.workspace.shelf.add(by, { id, name, type: "text/csv", size: content.length }, "own");
    return id;
  };
  const go = (actor: typeof me, op: string, input: Data = {}) => callAndWait(s.workspace, actor, op, input) as Promise<any>;
  const add = (collection: string, data: Data, by = owner, reason?: string): string => s.do(by, "create", { collection, data, ...(reason ? { reason } : {}) }).record.id;
  const hiddenPart = own ? "hushOther" : "plain";

  const person = add("people", { name: "hushPerson", state: "in", from: "2026-01-05", to: "2026-01-08" });
  const other = add("people", { name: "hushPerson2", state: "out" });
  const job = add("jobs", { title: "hushTitle", secret: "hushSecret", note: "mine", cost: 900, code: "a1", mine: "me", person, doc: file("file_doc", "hushDoc.pdf"), picture: file("file_pic", "ok.png"), lines: [{ what: "hushLine" }] }, owner, "hushReason first");
  const theirs = add("jobs", { title: "hushTitle", secret: "hushSecret", note: hiddenPart, code: own ? "hushCode" : "b", mine: "boss", doc: file("file_doc2", "hushDoc2.pdf") }, owner, "hushReason others");
  const shut = add("jobs", { title: "hushTitle", secret: "hushSecret3", note: "over", code: "shut", mine: "me", person }, owner, "hushReason shut");
  const lost = add("jobs", { title: "hushTitle", note: own ? "hushMoved" : "c", mine: "me" });
  s.do(owner, "update", { collection: "jobs", id: lost, data: { mine: "boss" } });
  add("vault", { name: "hushVault", job }, owner, "hushReason vault");
  s.do(owner, "update", { collection: "jobs", id: job, data: { cost: 950, secret: "hushSecret2" }, reason: "hushReason cost" });
  s.do(owner, "update", { collection: "jobs", id: job, data: { cost: 960, note: "mine again" }, reason: "hushReason both" });
  const gone = add("jobs", { title: "hushTitle", note: own ? "hushDeleted" : "gone", mine: "me" });
  s.do(owner, "delete", { collection: "jobs", id: gone, reason: "hushReason gone" });
  s.do(owner, "apply", { patch: { description: "A workspace" }, reason: "hushReason apply" });
  s.do(owner, "save_member", { id: "boss", name: "hushBoss", role: "staff" });
  // Work of the role itself: a change it could not fully see the result of.
  s.do(me, "update", { collection: "jobs", id: job, data: { note: "by me", title: "new" } });
  s.do(owner, "update", { collection: "jobs", id: job, data: { title: "hushTitle3" } });
  const alone = s.do(me, "create", { collection: "jobs", data: { note: "alone", secret: "s", mine: "me" } }).record.id;
  s.do(colleague, "update", { collection: "people", id: person, data: { state: "in" } });

  s.do(banto, "note", { text: "hushNote to nobody" });
  s.do(banto, "note", { text: own ? "hushNote on another" : "fine", collection: "jobs", id: theirs });
  s.do(banto, "note", { text: "on mine", collection: "jobs", id: job });
  const prepared = [
    s.do(banto, "prepare", { name: "hushPrepared", steps: [{ op: "update", collection: "jobs", id: job, data: { secret: "hushPlan" } }] }).change,
    s.do(colleague, "prepare", { name: "ours", steps: [{ op: "update", collection: "people", id: person, data: { name: "from colleague" } }] }).change,
    s.do(me, "prepare", { name: "my own", steps: [{ op: "update", collection: "jobs", id: job, data: { secret: "s", title: "t", cost: 5 } }, { op: "delete", collection: "jobs", id: job }] }).change,
  ];
  inUse(s.workspace);
  const asks = [banto, colleague, me].flatMap((who) => {
    const got = (() => { try { return s.do(who, "costly", { id: job, reason: who === banto ? "hushReason ask" : "please" }); } catch { return null; } })();
    return got ? [got.change as string] : [];
  });
  asks.push(s.do(banto, "purge", { collection: "jobs", id: gone }).change);
  file("file_csv", "plain.csv", me, "code,note,person\na1,new note,\nzz,bad,nobody\n");
  file("file_csv2", "hushFile.csv", owner, `code,note\nhushRow,bad\nq,${own ? "hushRow2" : "row"}\n`);
  const imported = await go(owner, "import_csv", { file: "file_csv2", collection: "jobs", skip: true });
  const own2 = await go(me, "import_csv", { file: "file_csv", collection: "jobs", key: "code", skip: true, preview: true });

  const card = (by: typeof me, title: string) => s.do(by, "save_shortcut", { title, html: `<p>${title}</p>`, data: { q: { collection: "people" } } }).shortcut.id as string;
  const shortcuts = [card(me, "mine"), card(owner, "hushShortcut"), card(colleague, "hushShortcut of a colleague")];
  shortcuts.push(s.do(owner, "share_shortcut", { id: card(owner, "for all"), for: ["staff"] }).shortcut.id);
  s.do(owner, "share_shortcut", { id: shortcuts[1], for: ["owner"] });

  const txs = s.db.all("SELECT DISTINCT tx FROM journal").map((r) => String(r.tx));
  const records = [alone, job, shut, theirs, lost, gone, person, other];
  const files = ["file_doc", "file_pic", "file_doc2", "file_csv", "file_csv2"];
  /** What to try for each argument, by its name. */
  const values: Record<string, unknown[]> = {
    collection: ["jobs", "people", "vault"], id: [...records, ...files, ...shortcuts, "nobody"], change: [...prepared, ...asks, ...txs, imported.change, own2.change, "nobody"], ids: [[job], [job, theirs]],
    version: [1, 2, 3], compare: [1, 2, true], by: ["owner", "me", { state: "in" }], before: [2, 9], limit: [1, 50], cursor: ["x"], as: ["owner"], wait: [0],
    where: ["note != ''", "secret != ''", "mine.name != ''", "person.name != ''"], search: ["mine", "ushTitle", "ushSecret"], sort: ["note", "secret", "count"],
    fields: [["note"], ["secret"], ["both", "last"]], expand: [["person"], ["doc"]], html: [true, "<p>x</p>"], group: [["note"], ["title"], ["person"], ["person.name"]],
    measures: [{ n: "count()" }, { n: "max(title)" }, { n: { op: "max", field: "title" } }, { n: { op: "max", field: "note" } }],
    data: [{ note: "n" }, { secret: "x" }, { note: "bad" }, { code: own ? "hushcode" : "b" }, { code: "a1" }, { code: "shut" }, { person: "nobody" }, { person }, { doc: "file_doc2" }, { picture: "file_doc" }, { mine: "boss" }, { name: "n", state: "in", from: "2026-01-06", to: "2026-01-07" }, { cost: "many" }, { last: "x" }, { q: { collection: "jobs", where: "secret != ''" } }, { q: { collection: "jobs", fields: ["note"] } }],
    records: [[{ note: "n" }, { note: "bad" }], [{ id: job, data: { note: "bad" } }], [{ id: theirs, data: { note: "n" } }]],
    state: [...STATES, "in"], note: ["n", ...s.db.all("SELECT id FROM notes").map((r) => String(r.id))], text: ["words"], take: ["1h"], done: [true], over: [true],
    approve: [true, false], action: ["touch"], words: ["w"], name: ["n"], from: ["2026-01-01"], to: ["2026-01-20"], length: ["2d"], amount: [1], hours: [{ open: "09:00", close: "10:00" }], rule: [1, 2],
    steps: [[{ op: "update", collection: "jobs", id: job, data: { note: "x" } }], [{ op: "update", collection: "jobs", id: theirs, data: { secret: "x" } }], [{ op: "ring", id: job }], [{ op: "touch", id: shut, words: "x" }], [{ op: "delete", collection: "people", id: person }], [{ op: "update", collection: "people", id: person, data: { name: "x" } }]],
    drop: [[1]], at: ["2027-01-01T00:00"], round: [1], path: ["/", "roles"], days: [2], topic: ["start", "blueprint", "rest"], unused: [true], largest: [true],
    file: files, header: [1], delimiter: [","], encoding: ["utf-8"], columns: [{ code: "code", note: "note" }, { t: "title" }, { note: "note", who: "person.name" }], key: ["code"], skip: [true], create: [false], clear: [true], dates: ["ymd"], decimal: [","], hooks: [true],
    guide: [false], title: ["n"], does: [["touch"], ["update people"]], wide: [true], for: [["staff"], ["owner"]],
    view: [[{ show: "table", of: "jobs" }], [{ show: "cards", of: "jobs", image: "picture" }], [{ show: "table", of: "people" }], [{ show: "table", of: "vault" }], [{ show: "table", of: "jobs", fields: ["secret"] }], [{ show: "table", of: "jobs", where: "secret != ''" }],
      [{ show: "bars", of: "jobs", by: "person" }], [{ show: "bars", of: "jobs", by: "secret" }], [{ show: "bars", of: "jobs", by: "person.name" }], [{ show: "numbers", of: "jobs", measures: { n: "max(title)" } }], [{ show: "calendar", of: "people" }], [{ show: "board", of: "jobs" }],
      [{ show: "record", of: "jobs", with: ["vault"] }], [{ show: "record", of: "people", with: ["jobs"] }], [{ show: "feed", of: "jobs" }], [{ show: "progress", of: "jobs", value: "cost", goal: 9 }], [{ show: "matrix", of: "jobs", by: "person", across: "mine" }], [{ show: "matrix", of: "jobs", by: "person.name", across: "secret" }],
      [{ show: "bars", of: "jobs", by: "mine", split: "person" }], [{ show: "bars", of: "jobs", by: "mine", split: "both" }], [{ show: "gantt", of: "people", from: "from", to: "to" }], [{ show: "gantt", of: "jobs", from: "createdAt", to: "updatedAt", lane: "person" }], [{ show: "week", of: "jobs", from: "createdAt" }],
      [{ show: "numbers", of: "jobs", than: { x: "secret != ''" } }], [{ show: "calendar", of: "people", by: "from", to: "to" }], [{ show: "gantt", of: "jobs", from: "createdAt", to: "updatedAt", value: "cost", goal: 9 }], [{ show: "gantt", of: "jobs", from: "createdAt", to: "updatedAt", after: "twin" }]],
    leaveChanged: [true], preview: [true], reason: ["r"], requestId: ["r1"], plugin: ["site"], person: [person],
  };
  return { ...s, go, values };
}

/** The required arguments in every combination, each with none, one and two of the others. */
function* attempts(op: Op, values: Record<string, unknown[]>): Generator<Data> {
  const fits = (name: string) => {
    const type = op.input[name]?.type;
    const list = values[name] ?? assert.fail(`${op.name} takes ${name}, and this test has no value to try for it`);
    return list.filter((v) => type === undefined || (type === "array" ? Array.isArray(v) : type === "integer" || type === "number" ? typeof v === "number" : type === "object" ? typeof v === "object" && !Array.isArray(v) : typeof v === type));
  };
  const others = Object.keys(op.input).filter((n) => !op.required.includes(n) && n !== "wait");
  for (const n of others) fits(n);
  let bases: Data[] = [{}];
  for (const name of op.required) bases = bases.flatMap((b) => fits(name).map((v) => ({ ...b, [name]: v })));
  for (const base of bases) {
    yield base;
    for (const [i, a] of others.entries())
      for (const v of fits(a)) {
        yield { ...base, [a]: v };
        for (const b of others.slice(i + 1)) for (const w of fits(b)) yield { ...base, [a]: v, [b]: w };
      }
  }
}

for (const setup of [{ journal: true, own: true }, { journal: false, own: true }, { journal: true, own: false }, { journal: false, own: true, approve: true }])
  test(`no operation shows a role what it may not read (${JSON.stringify(setup)})`, async () => {
    const s = await world(setup);
    // The AI of someone who decides hears of requests, but reads no more than they do elsewhere.
    const reader = "approve" in setup ? { ...me, kind: "agent" as const } : me;
    const found = new Set<string>();
    const [answered, refused] = [new Set<string>(), new Map<string, string>()];
    // An import goes on after the call, so it cannot be taken back. It comes last.
    const lasting = (op: Op) => op.name === "import_csv";
    for (const op of available(s.workspace, reader).sort((a, b) => Number(lasting(a)) - Number(lasting(b)))) {
      const all = [...attempts(op, s.values)];
      // Of too many, some from everywhere. REACH=100000 tries all.
      const step = Math.max(1, all.length / (lasting(op) ? 150 : Number(process.env.REACH) || 1500));
      for (let n = 0; n < all.length; n += step) {
        const input = all[Math.floor(n)]!;
        let answer: unknown;
        try {
          if (op.effect === "read" || lasting(op)) answer = await s.go(reader, op.name, input);
          else {
            // Whatever it changes is taken back, so that each call meets the same workspace.
            const back = {};
            try {
              s.db.tx(() => {
                answer = call(s.workspace, reader, op.name, input);
                // What they then see on the screen counts too, and what a tap on a record brings.
                const { view } = answer as { view?: { id: string } };
                if (op.name === "show_view" && view) {
                  const card = s.workspace.shortcuts.drawn(reader, s.workspace.shortcuts.open(reader, view.id).card);
                  const taps = Object.keys(card.data).filter((n) => /^(one|with)/.test(n)).flatMap((n) => s.values.id!.map((id) => s.workspace.shortcuts.ask(reader, card, n, { id }).rows));
                  answer = [answer, card.html, s.workspace.shortcuts.answers(reader, card).data, taps];
                }
                throw back;
              });
            } catch (e) {
              if (e !== back) throw e;
            }
          }
          answered.add(op.name);
          const { path } = answer as { path?: string };
          if (op.name === "export_csv" && path) {
            const { actor, query } = s.workspace.exported(path.split("/")[3]!);
            answer = await new Response(csvStream(s.workspace, actor, query)).text();
          }
        } catch (e) {
          answer = `${String((e as Error).message)} ${JSON.stringify(e)}`;
          refused.set(op.name, String(answer));
        }
        for (const [word] of JSON.stringify(answer ?? null).matchAll(/hush[A-Z]\w*( \w+)?/g)) found.add(`${op.name}: ${word}, such as ${JSON.stringify(input)}`);
      }
    }
    const short = new Map([...found].map((f) => [f.split(", such as")[0], f]));
    assert.deepEqual([...short.values()], []);
    // Only an operation that answered has shown anything. Requests are for a person of a higher role to decide.
    assert.deepEqual([...refused].filter(([name]) => !answered.has(name) && name !== "decide"), []);
  });
