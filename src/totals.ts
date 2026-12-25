import { column, compile, condition, dbName, type Kept, keptOf, partsIn, partsOf, scope, type Scope, table, totalsOf } from "./expr.ts";
import { type Db, Literals } from "./sql.ts";
import type { Blueprint } from "./types.ts";

/**
 * Totals that are kept as records are written, so that reading one does not depend on how many records it counts. Which ones, keptOf() in expr.ts says.
 * They stand in a table beside the collection, one row for each record that something was ever counted for. Triggers keep them right whatever writes:
 * what a record gave before is taken away, what it gives now is added. For a record itself a total is no change, so nothing else notices.
 */
const adds = ({ field }: Kept) => field.op === "sum" || field.op === "count";

/** A record a total counts, as an expression sees it: the row, where its own totals are, and what the statement reads it from. */
interface Side { alias: string; totals?: Scope["totals"]; from?: string }

/** While records only move between the database and the archive, nothing is counted. See cold.ts. */
const LAID = " WHEN NOT EXISTS (SELECT 1 FROM meta WHERE key = 'laid')";

/** Notes what records that go to the archive (1) or come back (-1) give to the totals over them, for when those are counted anew. */
export function carry(db: Db, bp: Blueprint, collection: string, ids: string[], sign: 1 | -1) {
  const list = JSON.stringify(ids);
  for (const { collection: at, name, field } of keptOf(bp).values()) {
    if (field.from !== collection || !adds({ collection: at, name, field })) continue;
    const s = () => scope({ blueprint: bp, params: new Literals(), now: new Date(0), row: { collection, alias: "t0" } });
    const value = field.field ? compile(field.field, s(), field.op === "sum") : "1";
    const v = field.where ? `CASE WHEN ${condition(field.where, s())} THEN ${value} END` : value;
    const parts = field.op === "sum" ? partsIn("v") : ["(v IS NOT NULL)"];
    db.all(`INSERT INTO carried(total, id, part, value) SELECT '${at}.${name}', p, n.value, ${sign} * sum(CASE n.value ${parts.map((part, i) => `WHEN ${i} THEN ${part}`).join(" ")} END) AS s` +
      ` FROM (SELECT ${column(bp, collection, "t0", field.via)} AS p, ${v} AS v FROM ${table(collection)} t0 WHERE t0.id IN (SELECT value FROM json_each(?)) AND t0.deleted_at IS NULL LIMIT -1), json_each('${JSON.stringify(parts.map((_, i) => i))}') n` +
      ` WHERE p IS NOT NULL GROUP BY p, n.value HAVING s != 0 ON CONFLICT(total, id, part) DO UPDATE SET value = value + excluded.value`, list);
  }
  if (sign < 0) db.all("DELETE FROM carried WHERE value = 0");
}

/** Everything as it should be: the tables, those that others are made of first, and the triggers. */
function wanted(bp: Blueprint, cold: Set<string>) {
  const kept = [...keptOf(bp).values()];
  const partsFor = ({ collection, name, field }: Kept): string[] => (field.op === "sum" ? partsOf(dbName(bp, collection, name)) : [`"${dbName(bp, collection, name)}"`]);
  const about = (collection: string, { alias, totals }: Side): Scope =>
    scope({ blueprint: bp, params: new Literals(), now: new Date(0), row: { collection, alias }, ...(totals ? { totals } : {}) });

  /** What a record gives to a total. */
  function gives({ field }: Kept, side: Side): string {
    const s = () => about(field.from, side);
    const value = field.field ? compile(field.field, s(), field.op === "sum") : "1";
    return field.where ? `CASE WHEN ${condition(field.where, s())} THEN ${value} END` : value;
  }

  /** To which record it gives. One that is deleted gives to none. */
  const to = ({ from, via }: Kept["field"], { alias }: Side) => `CASE WHEN ${alias}.deleted_at IS NULL THEN ${column(bp, from, alias, via)} END`;

  const parts = (total: Kept, v: string) => (total.field.op === "sum" ? partsIn(v) : [`(${v} IS NOT NULL)`]);

  /** Brings the totals of one collection up to date with what a record gave (was) and gives (is). */
  function turn(totals: Kept[], was: Side | null, is: Side | null): string[] {
    const target = totalsOf(totals[0]!.collection);
    const { via, from } = totals[0]!.field;
    const added = totals.filter(adds);
    const out: string[] = [];
    if (added.length) {
      const columns = added.flatMap(partsFor);
      const rows = [was && ([-1, was] as const), is && ([1, is] as const)].filter((x) => !!x)
        .map(([sign, side]) => `SELECT ${sign} AS s, ${to(totals[0]!.field, side)} AS p, ${added.map((t, i) => `${gives(t, side)} AS v${i}`).join(", ")}${side.from ? ` FROM ${side.from}` : ""}`);
      const sums = added.flatMap((t, i) => parts(t, `v${i}`)).map((part, i) => `sum(s * ${part}) AS ${columns[i]}`);
      out.push(`INSERT INTO ${target}(id, ${columns.join(", ")}) SELECT * FROM (SELECT p, ${sums.join(", ")} FROM (${rows.join(" UNION ALL ")}) WHERE p IS NOT NULL GROUP BY p)` +
        ` WHERE ${columns.join(" OR ")} ON CONFLICT(id) DO UPDATE SET ${columns.map((c) => `${c} = ${c} + excluded.${c}`).join(", ")}`);
    }
    for (const total of totals.filter((t) => !adds(t))) {
      const [name] = partsFor(total);
      const one = (side: Side, sql: string) => (side.from ? `(SELECT ${sql} FROM ${side.from})` : sql);
      if (is)
        out.push(`INSERT INTO ${target}(id, ${name}) SELECT p, v FROM (SELECT ${to(totals[0]!.field, is)} AS p, ${gives(total, is)} AS v${is.from ? ` FROM ${is.from}` : ""}) WHERE p IS NOT NULL AND v IS NOT NULL` +
          ` ON CONFLICT(id) DO UPDATE SET ${name} = excluded.${name} WHERE ${name} IS NULL OR excluded.${name} ${total.field.op === "max" ? ">" : "<"} ${name}`);
      if (!was) continue;
      // Only when the outermost one goes, the others are looked through for the next.
      const [p, v] = [one(was, to(totals[0]!.field, was)), one(was, gives(total, was))];
      const same = is ? ` AND NOT (${p} IS ${one(is, to(totals[0]!.field, is))} AND ${v} IS ${one(is, gives(total, is))})` : "";
      out.push(`UPDATE ${target} SET ${name} = (SELECT ${total.field.op}(${gives(total, { alias: "t1" })}) FROM ${table(from)} t1 WHERE ${column(bp, from, "t1", via)} IS ${target}.id AND t1.deleted_at IS NULL)` +
        ` WHERE id = ${p} AND ${name} IS ${v} AND ${name} IS NOT NULL${same}`);
    }
    return out;
  }

  const tables = new Map<string, { columns: string[]; made: Set<string>; fill: string[] }>();
  const triggers = new Map<string, { sql: string; target: string }>();
  // Totals over the same records by the same reference go together.
  const groups = new Map<string, Kept[]>();
  for (const total of kept) {
    const { collection, field } = total;
    const key = [collection, field.from, field.via].join();
    groups.set(key, [...(groups.get(key) ?? []), total]);
    const at = tables.get(collection) ?? { columns: [], made: new Set(), fill: [] };
    // One that has not begun is 0, or empty.
    at.columns.push(...partsFor(total).map((c) => (adds(total) ? `${c} NOT NULL DEFAULT 0` : c)));
    tables.set(collection, at);
  }
  for (const totals of groups.values()) {
    const { collection, field: { from, via } } = totals[0]!;
    const name = `k:${from}.${dbName(bp, from, via)}>${collection}`;
    const at = tables.get(collection)!;
    const trigger = (suffix: string, on: string, was: Side | null, is: Side | null, some = totals) =>
      triggers.set(`${name}:${suffix}`, { target: collection, sql: `CREATE TRIGGER "${name}:${suffix}" AFTER ${on}${cold.has(from) && (suffix === "new" || suffix === "gone") ? LAID : ""} BEGIN ${turn(some, was, is).join("; ")}; END` });
    const [was, is] = [{ alias: "old" }, { alias: "new" }];
    trigger("new", `INSERT ON ${table(from)}`, null, is);
    trigger("changed", `UPDATE ON ${table(from)}`, was, is);
    trigger("gone", `DELETE ON ${table(from)}`, was, null);

    // Totals of totals: they change without the record between them being written.
    const uses = new Set<string>();
    const nested = totals.filter((total) => {
      let any = false;
      const hears = (_: string, name: string) => ((any = true), uses.add(name), totalsOf(from));
      gives(total, { alias: "t0", totals: hears });
      return any;
    });
    if (nested.length) {
      at.made.add(from);
      const columns = kept.filter((t) => t.collection === from && uses.has(t.name)).flatMap(partsFor);
      const side = (row: "old" | "new", none = false): Side => ({
        alias: "t0", from: `${table(from)} t0 WHERE t0.id = new.id`,
        totals: () => `(SELECT ${columns.map((c) => `${none ? "NULL" : `${row}.${c}`} AS ${c}`).join(", ")})`,
      });
      trigger("began", `INSERT ON ${totalsOf(from)}`, side("old", true), side("new"), nested);
      trigger("turned", `UPDATE OF ${columns.join(", ")} ON ${totalsOf(from)}`, side("old"), side("new"), nested);
    }

    const columns = totals.flatMap(partsFor);
    const values = totals.flatMap((t, i) => (adds(t) ? parts(t, `v${i}`).map((part) => `sum(${part})`) : [`${t.field.op}(v${i})`]));
    // What each gives is worked out in rows of their own, see summarize() in workspace.ts.
    at.fill.push(`INSERT INTO ${totalsOf(collection)}(id, ${columns.join(", ")}) SELECT p, ${values.join(", ")} FROM (SELECT ${column(bp, from, "t0", via)} AS p, ${totals.map((t, i) => `${gives(t, { alias: "t0" })} AS v${i}`).join(", ")}` +
      ` FROM ${table(from)} t0 WHERE t0.deleted_at IS NULL LIMIT -1) WHERE p IS NOT NULL GROUP BY p ON CONFLICT(id) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(", ")}`);
  }
  return { tables, triggers };
}

/**
 * Makes the tables and triggers. A table whose triggers are as they should be is right, because they were there whenever something was written, also by an
 * earlier version. The others are counted anew.
 */
export function createTotals(db: Db, bp: Blueprint) {
  const { tables, triggers } = wanted(bp, new Set([...Object.keys(bp.archive?.records ?? {}), ...db.all("SELECT DISTINCT collection FROM cold WHERE back IS NULL").map((r) => String(r.collection))]));
  const there = db.all("SELECT type, name, sql FROM sqlite_master WHERE name LIKE 'k:%' AND type IN ('table', 'trigger')");
  const written = new Map(there.map((r) => [String(r.name), String(r.sql)]));
  const stale = new Set([...tables.keys()].filter((name) => !written.has(`k:${name}`)));
  for (const [name, { sql, target }] of triggers) if (written.get(name) !== sql) stale.add(target);
  for (const r of there) {
    if (r.type !== "trigger" || triggers.get(String(r.name))?.sql === r.sql) continue;
    db.all(`DROP TRIGGER "${r.name}"`);
    // One that is no longer wanted may have been the way in for some of the totals that stay.
    stale.add(/>(\w+):/.exec(String(r.name))![1]!);
  }
  for (let more = true; more; ) {
    more = false;
    for (const [name, { made }] of tables) if (!stale.has(name) && [...made].some((from) => stale.has(from))) (more = true), stale.add(name);
  }
  for (const r of there) if (r.type === "table" && (stale.has(String(r.name).slice(2)) || !tables.has(String(r.name).slice(2)))) db.all(`DROP TABLE "${r.name}"`);
  const fill = (name: string) => {
    if (!stale.delete(name)) return;
    const { columns, made, fill: statements } = tables.get(name)!;
    for (const from of made) fill(from);
    db.all(`CREATE TABLE ${totalsOf(name)} (id TEXT PRIMARY KEY, ${columns.join(", ")}) WITHOUT ROWID`);
    for (const statement of statements) db.all(statement);
    for (const { total, part } of db.all("SELECT DISTINCT total, part FROM carried WHERE total >= ?1 || '.' AND total < ?1 || '/'", name)) {
      const kept = keptOf(bp).get(String(total));
      if (!kept) continue;
      const at = kept.field.op === "sum" ? partsOf(dbName(bp, name, kept.name))[Number(part)]! : `"${dbName(bp, name, kept.name)}"`;
      db.all(`INSERT INTO ${totalsOf(name)}(id, ${at}) SELECT id, value FROM carried WHERE total = ? AND part = ? ON CONFLICT(id) DO UPDATE SET ${at} = ${at} + excluded.${at}`, total!, part!);
    }
  };
  for (const name of tables.keys()) fill(name);
  const now = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'k:%'").map((r) => String(r.name)));
  for (const [name, { sql }] of triggers) if (!now.has(name)) db.all(sql);
}
