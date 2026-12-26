import { rolesOf } from "./actors.ts";
import { fail } from "./errors.ts";
import { height } from "./height.ts";
import { Params } from "./sql.ts";
import { duration, localDate, neverChanges, offsetMinutes, isDate, normalizeDateTime } from "./time.ts";
import {
  type Actor,
  type Blueprint,
  type Data,
  type Field,
  type NoOverlap,
  isComputed,
  isSystemField,
  SYSTEM_FIELDS,
} from "./types.ts";

/**
 * Expressions. Row conditions of permissions, rules, computed fields and searches are all written in this one language.
 *
 * There is no evaluator: everything becomes SQL and SQLite computes it. With a second evaluator in JavaScript,
 * differences in null and types would open holes, such as acting on a record you cannot see in a list.
 */

export type Node =
  | { t: "lit"; v: string | number | boolean | null }
  | { t: "list"; items: Node[] }
  | { t: "path"; path: string[] }
  | { t: "call"; name: string; args: Node[] }
  | { t: "unary"; op: "not" | "-"; arg: Node }
  | { t: "binary"; op: string; left: Node; right: Node };

const TOKEN =
  /\s*(?:(\d+(?:\.\d+)?)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_][A-Za-z0-9_]*(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|\d+))*)|(==|!=|<=|>=|&&|\|\||[-+*\/%<>()[\],!&]))/y;

const ALIASES: Record<string, string> = { "&&": "and", "||": "or", "!": "not" };
const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  "==": 4,
  "!=": 4,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  in: 4,
  "&": 5,
  "+": 6,
  "-": 6,
  "*": 7,
  "/": 7,
  "%": 7,
};
const MAX_LENGTH = 2000;
const MAX_DEPTH = 40;
/** How many computed fields can be inside each other. */
const COMPUTED_DEPTH = 12;
/** Length of the SQL of one expression, and of all in one call. A few words can otherwise grow into something that keeps the database busy for minutes. */
const MAX_SQL = 60_000;
const MAX_SQL_ALL = 600_000;
/**
 * A query of a Durable Object has 100,000. So much for the computed fields of a record, and so much for what a caller asks for:
 * by whatever the blueprint may have as one field, a caller can filter and sort. Rules and actions are asked alone, so they may be longer.
 */
const MAX_FIELD = 24_000;
const MAX_COMPUTED = 50_000;
const MAX_ASKED = 40_000;
/** From this height on, a part of an expression is computed below the rest of it. */
const LOW = 24;
/** Durable Objects refuse 100. A field may be so high, and what a caller does with it a little higher. The rest is for the query around it. */
const HIGH = 78;
const ASKED_HIGH = 88;

/**
 * Where one expression is put together. What is needed more than once, or would make it too high, becomes a column of a row below,
 * is computed there once, and is called by its name from then on.
 */
interface Frame {
  columns: { name: string; sql: string }[];
  /** The column of what has been looked up already. */
  known: Map<string, string>;
}
const NAMES = /"#\d+\.\d+"/g;
/** Shorter pieces are never high. */
const isLow = (sql: string) => sql.length <= 150 || height(sql) <= LOW;
/** A single value from a table. What is within a SELECT counts twice when it stands in an expression, so a high one stands after FROM. */
const single = (value: string, from: string) => {
  const sql = `(SELECT ${value} FROM ${from})`;
  return isLow(sql) ? sql : `(SELECT "#0" FROM (SELECT ${value} AS "#0" FROM ${from}))`;
};
/** Worth a column when it is needed twice. */
export const isLong = (sql: string) => sql.length > 80 || sql.includes("SELECT");

/** Puts back what is named only once, so SQLite computes it only when it gets there. The rest comes in layers, each above those it names. */
function settle({ columns }: Frame, tops: string[]): { tops: string[]; layers: string[][] } {
  const uses = new Map<string, number>();
  for (const text of [...tops, ...columns.map((c) => c.sql)]) for (const [name] of text.matchAll(NAMES)) uses.set(name, (uses.get(name) ?? 0) + 1);
  const sqls = new Map(columns.map((c) => [c.name, c.sql]));
  const back = (text: string) => {
    for (const [name] of text.matchAll(NAMES)) {
      const sql = uses.get(name) === 1 ? sqls.get(name) : undefined;
      if (sql === undefined) continue;
      const whole = text.replace(name, () => sql);
      // With nothing around it, it gets no higher.
      if (text === name || isLow(whole)) (text = whole), sqls.delete(name);
    }
    return text;
  };
  for (const { name } of columns) if (sqls.has(name)) sqls.set(name, back(sqls.get(name)!));
  const settled = tops.map(back);
  const layers: string[][] = [];
  const at = new Map<string, number>();
  for (const [name, sql] of sqls) {
    const layer = Math.max(-1, ...[...sql.matchAll(NAMES)].map(([n]) => at.get(n) ?? -1)) + 1;
    at.set(name, layer);
    (layers[layer] ??= []).push(`${sql} AS ${name}`);
  }
  return { tops: settled, layers };
}

/** One value, with the row it is computed from below it. LIMIT keeps SQLite from writing a layer out again in each place of the one above. */
function assemble(frame: Frame, sql: string): string {
  const { tops: [top], layers } = settle(frame, [sql]) as { tops: [string]; layers: string[][] };
  if (!layers.length) return top;
  return single(top, layers.reduce((under, layer, i) => `(SELECT ${i ? "*, " : ""}${layer.join(", ")}${i ? ` FROM ${under}` : ""} LIMIT 1)`, ""));
}

/**
 * Several values of the same rows, with everything they share computed once. from turns a source of rows called r into one that has it all;
 * needs is what that source has to have.
 */
export function computeAll(sources: (string | Node)[], s: Scope): { values: string[]; needs: string; from: (rows: string) => string } {
  const frame: Frame = { columns: [], known: new Map() };
  const state = { ...s.state };
  const { tops, layers } = settle(frame, sources.map((source) => compile(source, { ...s, frame })));
  const length = [...tops, ...layers.flat()].reduce((sum, sql) => sum + sql.length, 0);
  if (s.strict && length > MAX_COMPUTED) broken(sources.filter((source) => typeof source === "string").join(", ").slice(0, 80), "together they are too large to compute", "The formulas they use count too. Make them shorter, or keep a part in a stored field that an action sets.");
  const fields = columnsIn([...tops, ...layers.flat()]);
  if (!s.bare && fields.length && SYSTEM_COLUMNS.length + fields.length + layers.flat().length > COLUMNS_MAX) {
    Object.assign(s.state, state);
    return computeAll(sources, { ...s, bare: "r", narrow: true });
  }
  return { values: tops, needs: needsOf([...tops, ...layers.flat()]), from: (rows) => layers.reduce((under, layer) => `(SELECT r.*, ${layer.join(", ")} FROM ${under} r LIMIT -1)`, rows) };
}

const broken = (source: string, why: string, hint?: string) =>
  fail("invalid", `Cannot read the expression "${source}": ${why}`, hint);

interface Token {
  kind: "number" | "string" | "name" | "op" | "end";
  text: string;
}

function tokenize(source: string): Token[] {
  if (source.length > MAX_LENGTH) broken(source.slice(0, 40) + "…", `it can have at most ${MAX_LENGTH} characters`);
  const tokens: Token[] = [];
  let at = 0;
  while (source.slice(at).trim() !== "") {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(source);
    if (!m) {
      const rest = source.slice(at).trim();
      return broken(
        source,
        `at "${rest.slice(0, 12)}"`,
        rest.startsWith("=") ? "Use == to compare." : undefined,
      );
    }
    at = TOKEN.lastIndex;
    if (m[1] !== undefined) tokens.push({ kind: "number", text: m[1] });
    else if (m[2] !== undefined)
      tokens.push({ kind: "string", text: m[2].slice(1, -1).replace(/\\(.)/g, "$1") });
    else if (m[3] !== undefined) {
      const word = m[3];
      tokens.push({ kind: /^(and|or|not|in)$/.test(word) ? "op" : "name", text: word });
    } else tokens.push({ kind: "op", text: ALIASES[m[4]!] ?? m[4]! });
  }
  tokens.push({ kind: "end", text: "the end" });
  return tokens;
}

const cache = new Map<string, Node>();

export function parse(source: string): Node {
  const known = cache.get(source);
  if (known) return known;
  const tokens = tokenize(source);
  let i = 0;
  let depth = 0;
  const peek = () => tokens[i]!;
  const isOp = (text: string) => peek().kind === "op" && peek().text === text;
  const expect = (text: string) => {
    if (!isOp(text)) broken(source, `expected "${text}" but found "${peek().text}"`);
    i++;
  };
  const list = (close: string): Node[] => {
    const items: Node[] = [];
    if (!isOp(close)) {
      items.push(binary(0));
      while (isOp(",")) {
        i++;
        items.push(binary(0));
      }
    }
    expect(close);
    return items;
  };

  function primary(): Node {
    const token = tokens[i++]!;
    if (token.kind === "number") return { t: "lit", v: Number(token.text) };
    if (token.kind === "string") return { t: "lit", v: token.text };
    if (token.kind === "name") {
      if (token.text === "true") return { t: "lit", v: true };
      if (token.text === "false") return { t: "lit", v: false };
      if (token.text === "null") return { t: "lit", v: null };
      if (isOp("(")) {
        i++;
        return { t: "call", name: token.text, args: list(")") };
      }
      return { t: "path", path: token.text.split(".") };
    }
    if (token.kind === "op") {
      if (token.text === "(") {
        const inner = binary(0);
        expect(")");
        return inner;
      }
      if (token.text === "[") return { t: "list", items: list("]") };
      if (token.text === "-") {
        if (++depth > MAX_DEPTH) broken(source, "it is nested too deeply");
        const arg = primary();
        depth--;
        return { t: "unary", op: "-", arg };
      }
    }
    return broken(source, `"${token.text}" cannot be here`);
  }

  function unary(): Node {
    if (isOp("not")) {
      i++;
      // not binds looser than a comparison and tighter than and: not a == b is not (a == b)
      return { t: "unary", op: "not", arg: binary(3) };
    }
    return primary();
  }

  function binary(min: number): Node {
    if (++depth > MAX_DEPTH) broken(source, "it is nested too deeply");
    let left = unary();
    for (;;) {
      // a not in b is not (a in b)
      const outside = isOp("not") && tokens[i + 1]!.kind === "op" && tokens[i + 1]!.text === "in";
      const token = outside ? tokens[i + 1]! : peek();
      const level = token.kind === "op" ? PRECEDENCE[token.text] : undefined;
      if (level === undefined || level < min) break;
      i += outside ? 2 : 1;
      const right = binary(level + 1);
      if (level === 4 && peek().kind === "op" && PRECEDENCE[peek().text] === 4)
        broken(source, "comparisons cannot be chained", "Split it, such as a < b and b < c.");
      left = { t: "binary", op: token.text, left, right };
      if (outside) left = { t: "unary", op: "not", arg: left };
    }
    depth--;
    return left;
  }

  const node = binary(0);
  if (peek().kind !== "end") broken(source, `"${peek().text}" is left over`);
  if (cache.size > 2000) cache.clear();
  cache.set(source, node);
  return node;
}

/** The names an expression can see. row is the record at hand, vars are values with a prefix such as actor. or input. */
export type Var =
  | { kind: "row"; collection: string; id: string | null; /** Where it is a row of the query instead: what it is called there. */ alias?: string }
  | { kind: "value"; value: Data; fields?: Record<string, Field> }
  /** What another service sent. Nobody here knows its fields, so what is not there is empty. */
  | { kind: "sent"; at: string };

/**
 * What is done for each record: comparing and calculating in steps, and going through a text or a date, or to another record, in walks. What is the
 * same for every record, such as today(), is done once.
 */
export interface Work { steps: number; walks: number }
export interface Scope {
  blueprint: Blueprint;
  params: Params;
  now: Date;
  row?: { collection: string; alias: string };
  /** The alias of a row that has only data and no columns for its fields, because nothing stored it yet or no longer does. */
  bare?: string;
  /** The same for a stored one, whose fields would be too many columns at once. */
  narrow?: boolean;
  /** What another service sent, whose fields go without a prefix. */
  sent?: Var & { kind: "sent" };
  vars: Record<string, Var>;
  /** For expressions a caller wrote. Throws when one touches a field they cannot read. Does not look inside computed fields. */
  guard?: (collection: string, field: string) => void;
  /** While a blueprint is checked: refuses sums with dates. One that is in use already keeps working, so its records stay readable. */
  strict?: boolean;
  /** When a caller's expression follows a reference, row permissions apply to where it leads too. */
  policy?: (collection: string, alias: string) => string | null;
  /** The same for a field that the caller sees in some of the records they see: when this one is among those. Elsewhere it is as if it were empty. */
  shows?: (collection: string, alias: string, field: string) => string | null;
  /**
   * Hears of every field an expression reads, those behind computed fields and references included. How says whether its value can be told from
   * what comes out: "own" in the record itself, "other" in another one, "used" when it only leads there. asked is set where it is only compared.
   */
  reads?: (collection: string, field: string, how: "own" | "other" | "used", asked: boolean) => void;
  /** Hears of every field with the way there, so that whoever keeps an outcome knows what to look at again when a record changes. */
  trail?: Trail;
  /** Hears when it looks at the clock. */
  clock?: () => void;
  /** Works everything out as it is now, also what a closed record keeps. */
  live?: boolean;
  /** Hears of comparisons without which a condition cannot hold: of a field of the record itself with something that is the same for all records. */
  bounds?: (bound: { field: string; op: string; sqls: string[] }) => void;
  /** We are inside a condition. */
  asked?: boolean;
  /** Whoever hears the outcome chooses what is compared, so what this expression compares itself is as good as told. */
  chosen?: boolean;
  /** Hears when the outcome depends on the time zone. */
  zoned?: () => void;
  /** Hears when it depends on what the caller hands in. */
  given?: () => void;
  /**
   * Set when many stored records are looked through. Says whether few enough have a value in a field with several values, so that it is quicker
   * to begin with those than to go along the order of the list. Left out for a single record, and for one that is not stored yet.
   */
  few?: (collection: string, field: string, value: string | number) => boolean;
  /** There is an index made for just this question, so it is the way however many records have the value. */
  prepared?: boolean;
  /** How many references and sums the caller may ask for. Each is looked up again for every record. */
  lookups?: number;
  /** Hears of the work a caller has asked for so far. */
  weighs?: (work: Work) => void;
  /** lookups counts the references and sums, size all that was put together on the way, length what came out. */
  state: { lookups: number; size: number; length: number } & Work;
  /** The computed fields this one is inside of, from the outside in. */
  inside?: string[];
  /** For a computed field, that of the expression naming it. */
  frame?: Frame;
  /** Where a total is kept, for the record of this alias: what stands after FROM. null counts it afresh. Left out, it is where keptOf() says. */
  totals?: (collection: string, name: string, alias: string) => string | null;
  /** Hears when the outcome can change though the record does not: it looks at another record, or at the clock. */
  strays?: () => void;
}

/** From one record to another: along a reference, or to the records that a total is made of. */
export type Hop = { from: string; ref: string } | { of: string; via: string };
/** How an expression gets to a record: the row of the query it began at, and the hops from there. */
export interface Way { base: string; hops: Hop[] }
export interface Trail {
  /** The way to each row, by its alias. One that is not here is where a way begins. */
  ways: Map<string, Way>;
  hear: (way: Way, collection: string, field: string) => void;
}
const wayTo = ({ ways }: Trail, alias: string): Way => ways.get(alias) ?? { base: alias, hops: [] };
const step = (trail: Trail | undefined, from: string, hop: Hop, to: string) => {
  const way = trail && wayTo(trail, from);
  if (way) trail.ways.set(to, { base: way.base, hops: [...way.hops, hop] });
};

export function scope(
  base: Pick<Scope, "blueprint" | "params" | "now"> & Partial<Scope>,
): Scope {
  return { vars: {}, state: { lookups: 0, size: 0, length: 0, steps: 0, walks: 0 }, ...base };
}

export function actorVar(actor: Actor): Var {
  return {
    kind: "value",
    value: { id: actor.id, name: actor.name, role: actor.role, roles: rolesOf(actor), kind: actor.kind },
    fields: { id: { type: "text" }, name: { type: "text" }, role: { type: "text" }, roles: { type: "select", options: [], multiple: true }, kind: { type: "text" } },
  };
}

/** Puts what was sent into the parameters, once for all the expressions that look into it. */
export const sentVar = (value: unknown, params: Params): Var & { kind: "sent" } => ({ kind: "sent", at: params.add(value) });

/** A place inside a JSON parameter. */
const inside = (at: string, path: string[]) => at.replace(/'\)$/, `${path.map((name) => (/^\d+$/.test(name) ? `[${name}]` : `."${name}"`)).join("")}')`);

export const table = (collection: string) => `"c_${collection}"`;
const names = new WeakMap<Blueprint, Map<string, Map<string, string>>>();
/** What a field is called in names of the database. To SQLite, a and A are the same, so the second of two such gets a mark. */
export function dbName(bp: Blueprint, collection: string, field: string): string {
  const known = names.get(bp) ?? new Map<string, Map<string, string>>();
  names.set(bp, known);
  let all = known.get(collection);
  if (!all) {
    const taken = new Set(["id"]);
    all = new Map(Object.keys(bp.collections[collection]?.fields ?? {}).map((name) => {
      let own = name;
      for (let n = 2; taken.has(own.toLowerCase()); n++) own = `${name}~${n}`;
      taken.add(own.toLowerCase());
      return [name, own];
    }));
    known.set(collection, all);
  }
  return all.get(field) ?? field;
}
/** The values of a field that holds several, each with the records that have it. SQLite keeps it in step, see schema.ts. */
export const valuesOf = (bp: Blueprint, collection: string, field: string) => `"m:${collection}:${dbName(bp, collection, field)}"`;
/** When a closure ends, as an index has it: a day without an end is that day, a time without one goes on. */
export const closedUntil = (bp: Blueprint, { in: name, from, to }: NonNullable<NoOverlap["closed"]>, alias = "") => {
  const at = (field: string) => column(bp, name, alias, field);
  return !to ? at(from) : `coalesce(${at(to)},${bp.collections[name]!.fields[from]!.type === "date" ? at(from) : "'9999'"})`;
};
/** What a field with several values holds, as rows. What was written while it still took one is a row too, until somebody writes it anew. */
export const rowsIn = (sql: string) => `json_each((SELECT CASE WHEN v IS NULL THEN '[]' WHEN v LIKE '[%' OR v LIKE '{%' THEN v ELSE json_array(v) END FROM (SELECT ${sql} AS v)))`;
export const holdsSeveral = (field: Field | undefined) => (field?.type === "ref" || field?.type === "select" || field?.type === "member") && field.multiple === true;

/** A Durable Object takes 100 columns in a table and in a row that comes out. The rest is for what is computed beside them. */
const COLUMNS_MAX = 90;
const FIELDS_MAX = 60;
/** What a table has before its fields. data holds the whole record as it was written, and is what everything else is made of. */
export const SYSTEM_COLUMNS = ["id", "version", "created_at", "created_by", "updated_at", "updated_by", "deleted_at", "data"];
const stands = new WeakMap<Blueprint, Map<string, Set<string>>>();
/**
 * Which fields also stand in a column of their own, where SQLite finds them without reading through the JSON. One value each, and none that may be long,
 * because it is stored twice. When there are too many, those that are counted and compared go first.
 */
export function columnsOf(bp: Blueprint, collection: string): Set<string> {
  const known = stands.get(bp) ?? new Map<string, Set<string>>();
  stands.set(bp, known);
  const there = known.get(collection);
  if (there) return there;
  const short = Object.entries(bp.collections[collection]?.fields ?? {}).filter(([, f]) =>
    !isComputed(f) && f.type !== "list" && f.type !== "markdown" && !("multiple" in f && f.multiple) && !(f.type === "text" && (f.maxLength ?? 0) > LONG_TEXT));
  const found = new Set<string>();
  for (const [name] of [...short.filter(([, f]) => f.type !== "text" && f.type !== "file"), ...short.filter(([, f]) => f.type === "text" || f.type === "file")])
    if (found.size < FIELDS_MAX) found.add(name);
  known.set(collection, found);
  return found;
}
/** What text may have when the blueprint does not say. */
const LONG_TEXT = 2000;
export const inData = (alias: string, field: string) => `json_extract(${alias && `${alias}.`}data,'$.${field}')`;
/** Where a field that is not computed is read. The only place that knows. */
export const column = (bp: Blueprint, collection: string, alias: string, field: string) =>
  isSystemField(field) ? `${alias && `${alias}.`}${SYSTEM_FIELDS[field]}`
    : columnsOf(bp, collection).has(field) ? `${alias && `${alias}.`}"f:${dbName(bp, collection, field)}"`
    : inData(alias, field);
/** The columns of fields that pieces of SQL read from r. */
const columnsIn = (sqls: string[]) => [...new Set(sqls.flatMap((sql) => [...sql.matchAll(/\br\.("f:[\w~]+"|kept\b)/g)].map((m) => m[1]!)))];
/** What rows called r need so that these pieces can be computed from them. */
export const needsOf = (sqls: string[]) => [...SYSTEM_COLUMNS, ...columnsIn(sqls)].map((c) => `r.${c}`).join(", ");

/**
 * An index on a field is not used against a TEXT column, because SQLite first turns the field into text.
 * A + on the column drops its type and the index works. The larger the child table, the more it helps.
 */
const isField = (sql: string) => /^(json_extract\(\w+\.data,'\$\.\w+'\)|\w+\."f:[\w~]+")$/.test(sql);
const plain = (sql: string, other: string) => (isField(other) && !isField(sql) && !sql.startsWith("json_extract(") ? `+${sql}` : sql);

/** The same comparison from the other side. */
const FLIPPED: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==" };
const YES_NO = new Set(["empty", "contains", "startsWith", "has"]);
const CONDITIONS = new Set(["==", "!=", "<", "<=", ">", ">=", "in", "and", "or"]);

/** A number by its first 15 digits, without what computing in binary leaves behind them. */
const DIGITS = (value: string) => `CAST(printf('%.15g',${value}) AS REAL)`;

/**
 * A result as it comes out on paper: 0.1 + 0.2 is 0.3. Without it, a rule such as paid >= total would refuse what is paid to the cent.
 * Sums also stop at 8 decimals, because taking away leaves a remainder where the last digits were.
 */
export const tidy = (sql: string, sum: boolean) => `CAST(nullif(printf('%.15g',coalesce(${sum ? `round(${sql},8)` : sql},9e999)),'Inf') AS NUMERIC)`;
/**
 * A sum adds two whole numbers, what is before the point and what is behind it in steps of 1e-8, because only whole numbers add up to the same in any
 * order, and take away without a trace. A value too large for that makes the sum endless, which tidy() turns into nothing. Where a sum is kept, the
 * third column counts those.
 */
const TOO_LARGE = "1e15";
const before = (v: string) => `CAST(${v} AS INTEGER)`;
const behind = (v: string) => `round((${v}-${before(v)})*1e8)`;
export const partsOf = (name: string): [string, string, string] => [`"${name}"`, `"${name}.f"`, `"${name}.x"`];
const keptSum = (name: string) => { const [w, f, x] = partsOf(name); return `iif(${x},9e999,${w}+${f}/1e8)`; };
export const partsIn = (v: string) => [
  `coalesce(iif(abs(${v})<${TOO_LARGE},${before(v)},0),0)`,
  `coalesce(iif(abs(${v})<${TOO_LARGE},CAST(${behind(v)} AS INTEGER),0),0)`,
  `coalesce(abs(${v})>=${TOO_LARGE},0)`,
];
export const tidied = (sum: number) => Number(Number(sum.toFixed(8)).toPrecision(15));

const zoneOf = (s: Scope) => {
  s.zoned?.();
  return s.blueprint.timezone ?? "UTC";
};
/**
 * The step from UTC to the clock on the wall, or back, at the time in value. Where the clocks change it depends on the date, so SQLite looks it up;
 * the workspace fills that table when a query needs it.
 */
const shift = (s: Scope, value: string, back = false) => {
  const zone = zoneOf(s);
  if (neverChanges(zone)) return `'${(back ? -1 : 1) * offsetMinutes(s.now, zone)} minutes'`;
  s.strays?.();
  const by = back ? "local" : "since";
  return `(SELECT ${back ? "-" : ""}z.minutes FROM offsets z WHERE z.zone = '${zone.replace(/'/g, "''")}' AND z.${by} <= ${value} ORDER BY z.${by} DESC LIMIT 1) || ' minutes'`;
};

/** An expression that chooses records: a yes/no field alone is written so that SQLite finds its index. */
export const condition = (source: string | Node, s: Scope) => compile(source, s, false, true);

export function compile(given: string | Node, s: Scope, within = false, chooses = false): string {
  const [node, source] = typeof given === "string" ? [parse(given), given] : [given, "a part of it"];
  const unknown = (what: string, names: string[]) =>
    broken(source, what, names.length ? `Names you can use: ${names.join(", ")}` : undefined);

  let { frame, asked = false } = s;
  /** The parts that all have to hold. */
  const demands = new Set<Node>();
  if (chooses && (s.bounds || s.shows) && !s.inside && s.row) {
    const walk = (n: Node): unknown => (n.t === "binary" && n.op === "and" ? (walk(n.left), walk(n.right)) : demands.add(n));
    walk(node);
  }
  function bound(field: Node, op: string, sqls: string[]) {
    const { collection, alias } = s.row!;
    if (!s.bounds || field.t !== "path" || field.path.length !== 1 || sqls.some((sql) => new RegExp(`\\b${alias}\\.|"#`).test(sql))) return;
    const [name] = field.path as [string];
    if (s.shows?.(collection, alias, name)) return;
    const def = s.blueprint.collections[collection]?.fields[name];
    if (def ? !isComputed(def) && !holdsSeveral(def) && def.type !== "list" && def.type !== "json" : isSystemField(name)) s.bounds({ field: name, op, sqls });
  }
  /** For a field that shows in some of the records only: the same said of the bare field, which adds nothing but lets SQLite use its index. */
  function indexed(side: Node, other: Node, value: string): string | null {
    const known = other.t === "lit" ? other.v : other.t === "path" ? atHand(other.path) : null;
    if (known == null || side.t !== "path" || side.path.length !== 1) return null;
    const { collection, alias } = s.row!;
    const def = s.blueprint.collections[collection]?.fields[side.path[0]!];
    return def && !isComputed(def) && !holdsSeveral(def) && s.shows?.(collection, alias, side.path[0]!) ? `${column(s.blueprint, collection, alias, side.path[0]!)} IS ${value}` : null;
  }
  /** What is in a condition tells yes or no, not its value. */
  function asking<T>(write: () => T): T {
    const outer = asked;
    asked = outer || !s.chosen || !!s.inside;
    try {
      return write();
    } finally {
      asked = outer;
    }
  }
  /** Puts something together in a frame of its own. */
  function apart(write: () => string): string {
    const outer = frame;
    frame = { columns: [], known: new Map() };
    try {
      return assemble(frame, write());
    } finally {
      frame = outer;
    }
  }
  /** How many rows inside each other we are in. Names go by it, so what computes the same reads the same, and is computed once. */
  let depth = Number(/^t(\d+)$/.exec(s.row?.alias ?? "")?.[1] ?? 0);
  function below(sql: string): string {
    const { columns } = frame!;
    const same = columns.find((c) => c.sql === sql);
    if (same) return same.name;
    const name = `"#${depth}.${columns.length + 1}"`;
    columns.push({ name, sql });
    return name;
  }

  /** Computed fields and the expressions in them. They run with the blueprint's rights, not the caller's. */
  function computed(collection: string, alias: string, name: string, field: Field, within: boolean): string {
    const own = `${collection}.${name}`;
    const chain = [...(s.inside ?? []), own];
    if (s.inside?.includes(own)) broken(source, `the computed field ${own} refers to itself`, chain.length > 2 ? `It goes ${chain.slice(chain.indexOf(own)).join(", ")}.` : undefined);
    if (chain.length > COMPUTED_DEPTH) broken(source, `${chain[0]} is computed from more than ${COMPUTED_DEPTH} computed fields inside each other`, "Keep one of those between in a stored field that an action sets.");
    // What the blueprint wrote does not count as asked for by the caller, except that it is looked up.
    const before = s.state.lookups;
    const { guard: _, policy: __, few: ___, frame: ____, shows: _____, ...trusted } = s;
    const inner = (row: Scope["row"]): Scope => ({ ...trusted, asked, inside: chain, vars: {}, ...(row ? { row } : {}) });
    /** What a closed record keeps comes before what would come out now. */
    const kept = (now: string) => {
      if (s.live || (alias === s.bare && !s.narrow) || !staysOf(s.blueprint).get(collection)?.has(name)) return now;
      return `(CASE WHEN json_type(${alias}.kept,'$.as.${name}') IS NOT NULL THEN json_extract(${alias}.kept,'$.as.${name}') ELSE ${now} END)`;
    };
    let sql: string;
    if (field.type === "formula") sql = kept(`(${compile(field.expr, { ...inner({ collection, alias }), ...(frame ? { frame } : {}) }, within)})`);
    else if (field.type === "rollup") {
      s.reads?.(field.from, field.via, "used", asked);
      step(s.trail, alias, { of: field.from, via: field.via }, `t${depth + 1}`);
      s.trail?.hear(wayTo(s.trail, `t${depth + 1}`), field.from, field.via);
      s.state.lookups++;
      const beside = (s.totals ?? keptAt(s.blueprint))(collection, name, alias);
      // Counting afresh tells what it reads, and while a blueprint is checked, what is wrong with it.
      if (!beside || s.reads || s.trail || (s.strict && !s.inside)) sql = afresh(field, alias, inner);
      else sql = "";
      const at = dbName(s.blueprint, collection, name);
      if (beside) sql = field.op === "min" || field.op === "max" ? `(SELECT "${at}" FROM ${beside})` : `coalesce((SELECT ${field.op === "count" ? `"${at}"` : keptSum(at)} FROM ${beside}),0)`;
      else s.strays?.();
      sql = kept(sql);
      if (field.op === "sum") sql = tidy(below(sql), false);
    } else return fail("internal", "Not a computed field");
    s.state.lookups = Math.min(s.state.lookups, before + 1);
    return sql;
  }

  /** A total, counted from the records it is about. */
  function afresh(field: Rollup, alias: string, inner: (row: Scope["row"]) => Scope): string {
    const child = `t${depth + 1}`;
    const childScope = inner({ collection: field.from, alias: child });
    const value = field.field ? compile(field.field, childScope, field.op === "sum") : "1";
    const where = field.where ? ` AND (${condition(field.where, { ...childScope, asked: true })})` : "";
    const several = holdsSeveral(s.blueprint.collections[field.from]?.fields[field.via]);
    // Deleted records are not in there, so counting needs nothing else.
    if (several && field.op === "count" && !where) return `(SELECT count(*) FROM ${valuesOf(s.blueprint, field.from, field.via)} WHERE value = +${alias}.id)`;
    const from = several
      ? `${valuesOf(s.blueprint, field.from, field.via)} l${child} CROSS JOIN ${table(field.from)} ${child} ON ${child}.id = l${child}.id WHERE l${child}.value = +${alias}.id${where}`
      : `${table(field.from)} ${child} WHERE ${column(s.blueprint, field.from, child, field.via)} IS +${alias}.id AND ${child}.deleted_at IS NULL${where}`;
    if (field.op === "sum") return `(SELECT "#0" FROM (SELECT coalesce(sum(iif(abs(v)<${TOO_LARGE},${before("v")},abs(v)*9e999))+sum(${behind("v")})/1e8,0) AS "#0" FROM (SELECT ${value} AS v FROM ${from} LIMIT -1)))`;
    return single(field.op === "count" ? "count(*)" : `${field.op}(${value})`, from);
  }

  /** Reads a value from one record (alias), following references. */
  function fromRow(collection: string, alias: string, path: string[], within: boolean): string {
    const [name, ...rest] = path as [string, ...string[]];
    const fields = s.blueprint.collections[collection]?.fields ?? {};
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (!field && !isSystemField(name))
      return unknown(`${collection} has no field ${name}`, Object.keys(fields));
    s.guard?.(collection, name);
    s.reads?.(collection, name, rest.length ? "used" : /^t\d/.test(alias) ? "other" : "own", asked);
    s.trail?.hear(wayTo(s.trail, alias), collection, name);
    const stored = field && isComputed(field) ? computed(collection, alias, name, field, within) : alias === s.bare && !isSystemField(name) ? inData(alias, name) : column(s.blueprint, collection, alias, name);
    const when = s.shows?.(collection, alias, name);
    const value = when ? `(CASE WHEN ${when} THEN ${stored} END)` : stored;
    if (!rest.length) return value;
    if (field?.type !== "ref" || field.multiple)
      return broken(source, `${name} does not refer to one record, so ${rest.join(".")} cannot be followed`);
    return follow(field.to, value, rest, within, () => step(s.trail, alias, { from: collection, ref: name }, `t${depth}`));
  }

  function follow(collection: string, id: string, rest: string[], within: boolean, along?: () => void): string {
    s.strays?.();
    s.state.lookups++;
    const alias = `t${++depth}`;
    along?.();
    const policy = s.policy?.(collection, alias);
    const value = apart(() => fromRow(collection, alias, rest, within));
    depth--;
    return single(value, `${table(collection)} ${alias} WHERE ${alias}.id = ${id} AND ${alias}.deleted_at IS NULL${policy ? ` AND (${policy})` : ""}`);
  }

  function resolve(path: string[], within = false): string {
    const [head, ...rest] = path as [string, ...string[]];
    const variable = Object.hasOwn(s.vars, head) ? s.vars[head] : undefined;
    if (variable && rest.length) {
      if (head === "input" || head === "item") s.given?.();
      if (variable.kind === "row" && variable.alias) return fromRow(variable.collection, variable.alias, rest, within);
      if (variable.kind === "row") return follow(variable.collection, s.params.add(variable.id), rest, within);
      if (variable.kind === "sent") return inside(variable.at, rest);
      const [name, ...deeper] = rest as [string, ...string[]];
      const field = variable.fields?.[name];
      if (variable.fields && !field)
        return unknown(`${head} has no ${name}`, Object.keys(variable.fields).map((n) => `${head}.${n}`));
      if (head === "before" && s.row) s.reads?.(s.row.collection, name, deeper.length ? "used" : "own", asked);
      const value = Object.hasOwn(variable.value, name) ? variable.value[name] : null;
      if (!deeper.length) return s.params.add(value);
      if (field?.type === "ref" && !field.multiple) return follow(field.to, s.params.add(value), deeper, within);
      return broken(source, `${deeper.join(".")} cannot be followed from ${head}.${name}`);
    }
    if (s.row) {
      const { collection, alias } = s.row;
      const read = () => fromRow(collection, alias, path, within);
      if (!frame) return read();
      // A formula reads with the blueprint's rights and the caller with their own, so the two are looked up apart.
      const key = `${s.reads && asked ? "condition " : ""}${s.inside ? "" : "asked "}${within ? "within " : ""}${path.join(".")}`;
      const known = frame.known.get(key);
      if (known) return known;
      const sql = read();
      if (!isLong(sql)) {
        frame.known.set(key, sql);
        return sql;
      }
      const name = below(sql);
      frame.known.set(key, name);
      return name;
    }
    if (s.sent) return inside(s.sent.at, path);
    return unknown(`there is no name ${path.join(".")}`, Object.keys(s.vars).map((n) => `${n}.…`));
  }

  /** Whether a list holds a value. */
  function holds(list: Node, item: Node): string {
    const value = emit(item);
    const rows = rowsOf(list);
    const name = list.t === "path" && list.path.length === 1 ? list.path[0]! : "";
    const known = item.t === "lit" ? item.v : item.t === "path" ? atHand(item.path) : undefined;
    if (s.few && s.row && !s.shows?.(s.row.collection, s.row.alias, name) && (typeof known === "string" || typeof known === "number") && holdsSeveral(s.blueprint.collections[s.row.collection]?.fields[name]) && s.few(s.row.collection, name, known))
      return `(${s.row.alias}.id IN (SELECT id FROM ${valuesOf(s.blueprint, s.row.collection, name)} WHERE value = ${value}))`;
    return `EXISTS(SELECT 1 FROM ${rows} j WHERE j.value IS ${value})`;
  }

  /** A value known before the query runs, such as actor.id or input.tag. */
  function atHand([head, name, ...deeper]: string[]): unknown {
    const variable = Object.hasOwn(s.vars, head!) ? s.vars[head!] : undefined;
    return variable?.kind === "value" && name && !deeper.length && Object.hasOwn(variable.value, name) ? variable.value[name] : undefined;
  }

  /** Turns a list into rows. */
  function rowsOf(arg: Node): string {
    if (arg.t === "path") {
      const [head, name] = arg.path;
      const variable = Object.hasOwn(s.vars, head!) ? s.vars[head!] : undefined;
      if (variable?.kind === "value" && arg.path.length === 2) {
        resolve(arg.path);
        const value = variable.value[name!];
        return s.params.each(Array.isArray(value) ? value : value == null ? [] : [value]);
      }
    }
    return rowsIn(emit(arg));
  }

  /**
   * Whether a field usually has this value in very many records: still empty, or in one of a few states. SQLite takes every index for as good as
   * the next and would go through all that is open anywhere, not through what one customer has. Alone, the condition still uses its index.
   */
  const many = (field: Node, value: Node) => !s.prepared &&
    ((value.t === "lit" && value.v === null) || (field.t === "path" && field.path.length === 1 && !!s.row && s.blueprint.collections[s.row.collection]?.fields[field.path[0]!]?.type === "select"));

  /** Whether something is a day or a moment, as far as the blueprint tells before looking at any value. */
  const timed = (n: Node) => timeType(n, s.blueprint, s.row?.collection, s.vars);

  /** Text that stands for a time, in the form it is stored in, so that it can be compared letter by letter. The same function reads what is written to a field. */
  function stored(n: Node & { t: "lit" }, type: "date" | "datetime", ordered: boolean, sure: boolean): Node {
    // What a condition from before means nothing by stays as it is, so that records under it remain readable.
    if (typeof n.v !== "string" || !n.v) return n;
    // '2027-06' and '2027' begin with their first day.
    const text = ordered && /^\d{4}(-\d{2})?$/.test(n.v) ? `${n.v}-01-01`.slice(0, 10) : n.v;
    const v = type === "date" ? (isDate(text) ? text : null) : normalizeDateTime(text, zoneOf(s));
    if (v !== null) return { t: "lit", v };
    return sure && (s.strict || s.guard) ? broken(source, `'${n.v}' is not a ${type === "date" ? "date" : "time"}`, `Write it like '2027-05-01'${type === "date" ? "" : " or '2027-05-01 10:00', by the clock of the workspace"}. For empty, use == null.`) : n;
  }

  /**
   * A value that has to be a time of this kind, because of what it stands beside. if() and the like hand that on to what they choose from.
   * Beside a moment, a day is its beginning where the workspace is. sure is false where other text has a meaning too, such as coalesce(due, 'none').
   */
  function beside(n: Node, type: Timed | null, ordered: boolean, sure = true): string {
    if (!type) return emit(n);
    if (!frame) return apart(() => beside(n, type, ordered, sure));
    if (n.t === "lit") return emit(stored(n, type === "either" ? writtenAs(String(n.v)) : type, ordered, sure));
    if (n.t === "call" && CHOICES.has(n.name)) return sized(n, call(n.name, n.args, type === "either" ? timed(n) ?? spoken(n) : type));
    const own = timed(n);
    if (!own && type !== "date" && saysText(n)) {
      // Only its value shows what it says: a day, a moment, a time by the clock of the workspace, or another word.
      return once(emit(n), (value) => once(`CASE WHEN ${isDay(value)} THEN strftime('%Y-%m-%dT%H:%M:%f',${value}) END`, (clock) =>
        `CASE WHEN ${clock} IS NULL OR ${value} NOT GLOB '????-??-??*'${type === "datetime" ? "" : ` OR length(${value}) = 10`} THEN ${value} WHEN ${value} GLOB '*Z' OR ${value} GLOB '*[+-]??:??' THEN ${clock} || 'Z' ELSE strftime('%Y-%m-%dT%H:%M:%fZ',${clock},${shift(s, clock, true)}) END`));
    }
    if (type !== "datetime" || (own !== "date" && own !== "either")) return emit(n);
    return once(emit(n), (value) => {
      const begins = `strftime('%Y-%m-%dT%H:%M:%fZ',${value},${shift(s, value, true)})`;
      return own === "date" ? begins : `CASE WHEN length(${value}) = 10 THEN ${begins} ELSE ${value} END`;
    });
  }

  /** SQLite takes 2027-02-29 for the first of March. */
  const isDay = (value: string) => `date(substr(${value},1,10)) IS substr(${value},1,10)`;

  /** Whether it gives text that may say a time, such as a day and an hour joined, or what another service sent. */
  const saysText = (n: Node, collection = s.row?.collection, vars = s.vars, depth = 0): boolean => {
    if (n.t === "binary") return n.op === "&";
    if (n.t === "call") return ["trim", "replace", "upper"].includes(n.name);
    if (n.t !== "path") return false;
    const { field, at } = fieldAt(n.path, s.blueprint, collection, vars);
    if (field?.type === "formula") return depth <= COMPUTED_DEPTH && saysText(parse(field.expr), at, {}, depth + 1);
    return field ? field.type === "text" : !isSystemField(n.path.at(-1)!);
  };

  /** What a function takes as a time. */
  const time = (n: Node) => {
    const sql = beside(n, "either", false);
    return timed(n) || !saysText(n) ? sql : once(sql, (value) => `CASE WHEN ${value} NOT GLOB '????-??-??*' OR ${isDay(value)} THEN ${value} END`);
  };

  /** A value as it is joined to text: 6, not 6.0. */
  function written(n: Node, sql: string): string {
    if (n.t === "lit" || (n.t === "binary" && n.op === "&") || (n.t === "call" && ["now", "today", "date", "month", "year", "add", "lower", "upper", "trim"].includes(n.name))) return sql;
    const field = n.t === "path" && n.path.length === 1 && s.row ? s.blueprint.collections[s.row.collection]?.fields[n.path[0]!]?.type : undefined;
    if (field && !["number", "formula", "rollup"].includes(field)) return sql;
    return once(sql, (value) => `CASE WHEN typeof(${value}) = 'real' AND ${value} = CAST(${value} AS INTEGER) THEN CAST(${value} AS INTEGER) ELSE ${value} END`);
  }

  /** For functions that need a value several times. A long one is computed once, below. */
  const once = (value: string, use: (value: string) => string): string => `(${use(isLong(value) ? below(value) : value)})`;

  /** type is the kind of time the surroundings want, for the functions that choose one of several values. */
  function call(name: string, args: Node[], type: Timed | null = CHOICES.has(name) ? timed({ t: "call", name, args }) : null): string {
    const arity = (min: number, max = min) => {
      if (args.length < min || args.length > max)
        broken(source, `${name}() takes ${min === max ? min : `${min} to ${max}`} arguments`);
    };
    const arg = (n: number) => emit(args[n]!);
    const shifted = () => {
      arity(0, 1);
      s.strays?.();
      s.clock?.();
      if (!args.length) return s.now;
      const node = args[0]!;
      const ms = node.t === "lit" && typeof node.v === "string" ? duration(node.v) : null;
      if (ms === null) return broken(source, `${name}() takes a length such as '-2d' or '30m'`);
      return new Date(s.now.getTime() + ms);
    };
    switch (name) {
      case "now":
        return s.params.add(shifted().toISOString());
      case "today":
        return s.params.add(localDate(shifted(), zoneOf(s)));
      case "date": {
        arity(1);
        return once(time(args[0]!), (value) => `CASE WHEN length(${value}) = 10 THEN ${value} ELSE date(${value},${shift(s, value)}) END`);
      }
      case "time": {
        arity(1);
        return once(time(args[0]!), (value) => `CASE WHEN length(${value}) = 10 THEN '00:00' ELSE strftime('%H:%M',${value},${shift(s, value)}) END`);
      }
      case "month":
        arity(1);
        return `substr(${call("date", args)},1,7)`;
      case "year":
        arity(1);
        return `substr(${call("date", args)},1,4)`;
      case "weekday":
        arity(1);
        return once(call("date", args), (value) => `(CAST(strftime('%w',${value}) AS INTEGER) + 6) % 7 + 1`);
      case "add": {
        arity(3);
        const unit = args[2]!;
        // A day has no time of its own. With hours added it is a moment, counted from midnight where the workspace is.
        const clock = unit.t === "lit" && (unit.v === "minutes" || unit.v === "hours");
        if (unit.t !== "lit" || !["minutes", "hours", "days", "months"].includes(String(unit.v)))
          broken(source, "the unit of add(date, number, unit) is 'minutes', 'hours', 'days' or 'months'");
        // Days and months go by the clock on the wall: 9:00 stays 9:00 when the clocks change, and the last day of a month is the one there.
        const moment = (value: string, step: string) => {
          const iso = "'%Y-%m-%dT%H:%M:%fZ'";
          const fixed = neverChanges(zoneOf(s));
          if (clock || (fixed && unit.t === "lit" && unit.v === "days")) return `strftime(${iso},${value},${step})`;
          if (fixed) return `strftime(${iso},${value},${shift(s, value)},${step},${shift(s, value, true)})`;
          return once(`strftime('%Y-%m-%dT%H:%M:%f',${value},${shift(s, value)},${step})`, (local) => `strftime(${iso},${local},${shift(s, local, true)})`);
        };
        return once(arg(1), (amount) => once(time(args[0]!), (value) => {
          // A month after January 31 is the last day of February, as people count it.
          const step = `(${amount}) || ' ${(unit as { v: string }).v}'${unit.t === "lit" && unit.v === "months" ? ",'floor'" : ""}`;
          return `CASE WHEN length(${value}) = 10 THEN ${clock ? `strftime('%Y-%m-%dT%H:%M:%fZ',${value},${shift(s, value, true)},${step})` : `date(${value},${step})`} ELSE ${moment(value, step)} END`;
        }));
      }
      case "days":
        arity(2);
        if (timed(args[0]!) && timed(args[0]!) !== "either" && timed(args[0]!) === timed(args[1]!)) return `(julianday(${time(args[1]!)}) - julianday(${time(args[0]!)}))`;
        // Between a day and a moment, the day begins at midnight where the workspace is.
        return once(time(args[0]!), (a) => once(time(args[1]!), (b) => {
          const from = (value: string) => `CASE WHEN length(${value}) = 10 THEN julianday(${value},${shift(s, value, true)}) ELSE julianday(${value}) END`;
          return `CASE WHEN (length(${a}) = 10) = (length(${b}) = 10) THEN julianday(${b}) - julianday(${a}) ELSE ${from(b)} - ${from(a)} END`;
        }));
      case FAR: {
        if (together(args, timed)) return call("days", [args[1]!, args[0]!]);
        const number = (value: string) => `typeof(${value}) IN ('integer','real')`;
        return once(arg(0), (a) => once(arg(1), (b) => `CASE WHEN ${number(a)} AND ${number(b)} THEN round(${a} - ${b},8) END`));
      }
      case "if":
        arity(3);
        return `(CASE WHEN ${asking(() => arg(0))} THEN ${beside(args[1]!, type, false, false)} ELSE ${beside(args[2]!, type, false, false)} END)`;
      case "coalesce":
        arity(2, 8);
        return `coalesce(${args.map((a) => beside(a, type, false, false)).join(",")})`;
      case "min":
      case "max":
        arity(2, 8);
        return `${name}(${args.map((a) => beside(a, type, true)).join(",")})`;
      case "empty":
        arity(1);
        return `(coalesce(${arg(0)},'') IN ('','[]'))`;
      case "len":
        arity(1);
        return `length(${arg(0)})`;
      case "lower":
      case "upper":
      case "trim":
      case "abs":
        arity(1);
        return `${name}(${arg(0)})`;
      case "round":
        arity(1, 2);
        // 7.755 is stored as a little less. Taken by its first 15 digits and nudged by the smallest step, a half goes up as it does on paper.
        return once(arg(0), (value) => `CASE WHEN ${value} IS NULL THEN NULL ELSE round(${DIGITS(value)} * 1.0000000000000004${args[1] ? `,${arg(1)}` : ""}) END`);
      case "floor":
        arity(1);
        return once(once(arg(0), (value) => `CASE WHEN typeof(${value}) = 'real' THEN ${DIGITS(value)} ELSE ${value} END`), (value) => `CAST(${value} AS INTEGER) - (${value} < CAST(${value} AS INTEGER))`);
      case "contains":
        arity(2);
        return `(instr(lower(${arg(0)}),lower(${arg(1)})) > 0)`;
      case "replace":
        arity(3);
        // Texts that grow at every level would fill the memory.
        if (args.slice(1).some((a) => a.t !== "lit" || typeof a.v !== "string") || String((args[1] as { v: unknown }).v).length < Math.max(1, String((args[2] as { v: unknown }).v).length))
          broken(source, "replace(text, part, new) takes two texts in quotes, and the new one cannot be longer");
        return `replace(${args.map((a) => emit(a)).join(",")})`;
      case "startsWith":
        arity(2);
        return `(instr(${arg(0)},${arg(1)}) = 1)`;
      case "has":
        arity(2);
        return holds(args[0]!, args[1]!);
      default:
        return unknown(`there is no function ${name}()`, FUNCTIONS.map((f) => f.split(" ")[0]!));
    }
  }

  /** Whether it is always a whole number, so that computing leaves nothing behind it. */
  const whole = (n: Node): boolean => {
    if (n.t === "lit") return typeof n.v !== "number" || Number.isInteger(n.v);
    if (n.t === "unary") return whole(n.arg);
    if (n.t === "binary") return n.op === "%" || (n.op !== "/" && whole(n.left) && whole(n.right));
    return n.t === "path" && n.path.length === 1 && !!s.row && wholeField(s.blueprint, s.row.collection, n.path[0]!);
  };

  function emit(n: Node, within = false): string {
    // What a condition is joined from, and what it compares, stays apart, so that SQLite finds the indexes and stops at the first no.
    if (!frame && !(n.t === "binary" && CONDITIONS.has(n.op)) && !(n.t === "unary" && n.op === "not")) return apart(() => emit(n, within));
    const bare = write(n, within);
    const sql = sized(n, within || !computes(n) || whole(n) ? bare : tidy(bare, adds(n)));
    return !frame || isLow(sql) ? sql : below(sql);
  }

  /** A condition. A yes/no field alone is compared with yes, because SQLite takes an index only for a comparison. */
  const holding = (n: Node): string => {
    const sql = emit(n);
    return n.t === "path" && isField(sql) && kindOf(n, s.blueprint, s.row?.collection, s.vars) === "boolean" ? `(${sql} = 1)` : sql;
  };

  /** a and b and c and d, as (a and b) and (c and d). */
  function joined(op: "and" | "or", n: Node): string {
    const parts: string[] = [];
    const walk = (node: Node): unknown => (node.t === "binary" && node.op === op ? (walk(node.left), walk(node.right)) : parts.push(holding(node)));
    walk(n);
    const join = (from: number, to: number): string => {
      if (to - from === 1) return parts[from]!;
      const middle = Math.ceil((from + to) / 2);
      return `(${join(from, middle)} ${op.toUpperCase()} ${join(middle, to)})`;
    };
    return join(0, parts.length);
  }

  const tooLarge = () => broken(source.slice(0, 80), "it is too large to compute", "The formulas it uses count too. Make it shorter, or keep a part in a stored field that an action sets.");

  function sized(n: Node, sql: string): string {
    if (s.guard && s.state.lookups > (s.lookups ?? Infinity)) return broken(source.slice(0, 80), "it follows too many references or sums", "Ask for less at once.");
    return sql.length > MAX_SQL || (n.t === "path" && (s.state.size += sql.length) > MAX_SQL_ALL) ? tooLarge() : sql;
  }

  function write(n: Node, within: boolean): string {
    if (!asked && (!s.chosen || s.inside) && ((n.t === "binary" && CONDITIONS.has(n.op)) || (n.t === "call" && YES_NO.has(n.name)))) return asking(() => write(n, within));
    switch (n.t) {
      case "lit":
        if (n.v === null) return "NULL";
        return s.params.add(typeof n.v === "boolean" ? Number(n.v) : n.v);
      case "list":
        return broken(source, "[…] can only be on the right of in");
      case "path":
        return resolve(n.path, within);
      case "call":
        return call(n.name, n.args);
      case "unary":
        return n.op === "not" ? `(NOT (${emit(n.arg)}))` : `(-(${emit(n.arg, within)}))`;
      case "binary": {
        if (n.op === "in") {
          if (n.right.t === "list") {
            const type = together([n.left, ...n.right.items], timed);
            const left = beside(n.left, type, false);
            if (!n.right.items.length) return "0";
            const items = n.right.items.map((a) => beside(a, type, false));
            if (demands.has(n)) bound(n.left, "==", items);
            return `(${left} IN (${items.join(",")}))`;
          }
          if (demands.has(n)) bound(n.left, "in", [`(SELECT json_group_array(value) FROM ${rowsOf(n.right)})`]);
          return holds(n.right, n.left);
        }
        if (n.op === "and" || n.op === "or") return joined(n.op, n);
        if (s.strict && ["+", "-", "*", "/"].includes(n.op) && (timed(n.left) || timed(n.right)))
          return n.op === "-" && timed(n.left) && timed(n.right)
            ? broken(source, "one date cannot be taken from another with -", "days(from, to) counts the days between them. Between two moments it has fractions, so days(from, to) * 24 are the hours.")
            : broken(source, `a date cannot be used with ${n.op}`, "To move a date, use add(date, 3, 'days'). To count between two, use days(from, to).");
        // Sums within a product are tidied on their own, because only there the remainders of taking away can be told. So are computed fields.
        const part = (side: Node) => computes(n) && side.t !== "path" && (adds(n) || !adds(side));
        const compares = /^[=!<>]/.test(n.op);
        const type = compares ? together([n.left, n.right], timed) : null;
        const ordered = /^[<>]/.test(n.op);
        const a = compares ? beside(n.left, type, ordered) : emit(n.left, part(n.left));
        const b = compares ? beside(n.right, type, ordered) : emit(n.right, part(n.right));
        const left = compares ? plain(a, b) : a;
        const right = compares ? plain(b, a) : b;
        if (demands.has(n) && FLIPPED[n.op]) bound(n.left, n.op, [b]), bound(n.right, FLIPPED[n.op]!, [a]);
        const near = n.op === "==" && demands.has(n) ? (indexed(n.left, n.right, right) ?? indexed(n.right, n.left, left)) : null;
        if (near) return `(${left} IS ${right} AND ${near})`;
        if (n.op === "==") return isField(left) && many(n.left, n.right) || isField(right) && many(n.right, n.left) ? `likely(${left} IS ${right})` : `(${left} IS ${right})`;
        if (n.op === "!=") return `(${left} IS NOT ${right})`;
        if (n.op === "&") return `(coalesce(${written(n.left, left)},'') || coalesce(${written(n.right, right)},''))`;
        if (n.op === "/") return `(${left} * 1.0 / ${right})`;
        return `(${left} ${n.op} ${right})`;
      }
    }
  }
  const sql = chooses ? holding(node) : emit(node, within);
  if (s.inside || s.frame) return sql;
  if (s.weighs) {
    addWork(node, s.state);
    s.weighs(s.state);
  }
  s.state.length += sql.length;
  if (s.state.length > (s.guard ? MAX_ASKED : !s.strict ? Infinity : s.row && node.t === "path" ? MAX_FIELD : MAX_COMPUTED)) return tooLarge();
  if ((s.strict || s.guard) && height(sql) > (s.guard ? ASKED_HIGH : HIGH)) return broken(source.slice(0, 80), "it is computed over too many steps inside each other", "Keep one of those between in a stored field that an action sets.");
  return sql;
}

type Rollup = Field & { type: "rollup" };
/** A total that is kept beside the records of its collection. totals.ts makes the tables and keeps them right. */
export interface Kept { collection: string; name: string; field: Rollup }
/** What is kept beside the records of a collection. */
export const totalsOf = (collection: string) => `"k:${collection}"`;
/** How many totals of totals of totals. A Durable Object lets ten triggers set each other off. */
const KEPT_DEPTH = 5;
/** A total longer than this is counted when it is read. */
const KEPT_LENGTH = 4000;
const kept = new WeakMap<Blueprint, Map<string, Kept>>();

/**
 * Which totals are kept as records are written, by their full names, those that others are made of first. It takes that they hang on nothing but the
 * records they count: no clock, no reference to follow. The others are counted when they are read, with the same outcome.
 */
export function keptOf(bp: Blueprint): Map<string, Kept> {
  const known = kept.get(bp);
  if (known) return known;
  const found = new Map<string, Kept>();
  const seen = new Set<string>();
  /** Which tables of totals a table of totals is made from. */
  const made = new Map<string, Set<string>>();
  const deep = (collection: string, way: string[] = []): number =>
    way.includes(collection) ? Infinity : 1 + Math.max(0, ...[...(made.get(collection) ?? [])].map((from) => deep(from, [...way, collection])));
  /** A mistake in one is told where the blueprint is checked. */
  function visit(collection: string, name: string): boolean {
    const own = `${collection}.${name}`;
    const field = bp.collections[collection]!.fields[name];
    if (field?.type !== "rollup" || seen.has(own)) return found.has(own);
    seen.add(own);
    const via = bp.collections[field.from]?.fields[field.via];
    if (via?.type !== "ref" || via.multiple) return false;
    let strays = false;
    let nested = false;
    const s = scope({
      blueprint: bp, params: new Params(), now: new Date(0), row: { collection: field.from, alias: "t0" }, strays: () => void (strays = true),
      totals: (at, total) => (visit(at, total) ? ((nested = true), totalsOf(at)) : null),
    });
    let sql: string;
    try {
      sql = [field.field && compile(field.field, s), field.where && condition(field.where, s)].filter(Boolean).join();
    } catch {
      return false;
    }
    if (strays || sql.length > KEPT_LENGTH || height(sql) > LOW * 2) return false;
    if (nested) {
      const from = made.get(collection) ?? new Set();
      if (!from.has(field.from)) {
        made.set(collection, new Set([...from, field.from]));
        if (Object.keys(bp.collections).some((c) => deep(c) > KEPT_DEPTH)) return made.set(collection, from), false;
      }
    }
    found.set(own, { collection, name, field });
    return true;
  }
  for (const [collection, { fields }] of Object.entries(bp.collections)) for (const name of Object.keys(fields)) visit(collection, name);
  kept.set(bp, found);
  return found;
}
const keptAt = (bp: Blueprint) => (collection: string, name: string, alias: string) => (keptOf(bp).has(`${collection}.${name}`) ? `${totalsOf(collection)} WHERE id = ${alias}.id` : null);

/** What a value that stays was read from beyond what is closed with it: another record, whose words it holds. */
export interface Beyond { way: Way; collection: string; field: string }
const stay = new WeakMap<Blueprint, Map<string, Map<string, Beyond[]>>>();
/** The references by which records belong to one that can be closed, such as "orders.bill". Whichever way that is closed, they are closed with it. */
export const belongs = (bp: Blueprint) => new Set(Object.values(bp.collections).flatMap(({ lock }) => lock?.with ?? []));

/**
 * The computed fields a closed record keeps as they were, for each collection that can be closed. The others go on moving: what looks at the clock, at a
 * field that may still change, or sums up records that do not belong to what is closed. Compiling says which, so nobody lists them.
 */
export function staysOf(bp: Blueprint): Map<string, Map<string, Beyond[]>> {
  const known = stay.get(bp);
  if (known) return known;
  const found = new Map<string, Map<string, Beyond[]>>();
  const by = belongs(bp);
  const parts = new Set([...by].map((name) => name.split(".")[0]!));
  for (const [collection, { fields, lock }] of Object.entries(bp.collections)) {
    if (!lock && !parts.has(collection)) continue;
    const kept = new Map<string, Beyond[]>();
    found.set(collection, kept);
    for (const [name, field] of Object.entries(fields)) {
      if (!isComputed(field)) continue;
      const beyond: Beyond[] = [];
      let moves = false;
      const hear = (way: Way, at: string, read: string) => {
        const out = way.hops.find((hop) => !by.has("ref" in hop ? `${hop.from}.${hop.ref}` : `${hop.of}.${hop.via}`));
        if (out && "ref" in out) beyond.push({ way, collection: at, field: read });
        else if (out || bp.collections[at]!.lock?.except?.includes(read)) moves = true;
      };
      try {
        compile(name, scope({ blueprint: bp, params: new Params(), now: new Date(0), row: { collection, alias: "r" }, live: true, totals: () => null, clock: () => void (moves = true), trail: { ways: new Map(), hear } }));
      } catch {
        // A mistake in it is told where the blueprint is checked.
        continue;
      }
      if (!moves) kept.set(name, beyond);
    }
  }
  stay.set(bp, found);
  return found;
}

const varies = (n: Node): boolean =>
  n.t === "path" ? n.path[0] !== "actor" : n.t === "call" ? n.args.some(varies) : n.t === "unary" ? varies(n.arg) : n.t === "binary" && (varies(n.left) || varies(n.right));

function addWork(n: Node, work: Work) {
  if (n.t === "path") work.walks += n.path.length > 1 && n.path[0] !== "actor" ? 1 : 0;
  else if (n.t === "call") {
    if (varies(n)) work.walks++;
    for (const arg of n.args) addWork(arg, work);
  } else if (n.t === "unary") addWork(n.arg, work);
  else if (n.t === "binary") {
    work[n.op === "&" ? "walks" : "steps"]++;
    addWork(n.left, work);
    addWork(n.right, work);
  }
}

/** either is a day for one record and a moment for another. */
type Timed = "date" | "datetime" | "either";
/** The functions whose answer is one of the values they are given, and those values. */
const CHOICES = new Set(["if", "coalesce", "min", "max"]);
const choices = (n: Node) => (n.t === "call" && CHOICES.has(n.name) ? n.args.slice(n.name === "if" ? 1 : 0).filter((a) => a.t !== "lit" || (a.v !== null && a.v !== "")) : []);
/** Text as it was written, or one of several. What kind of value it is shows only from what is around it. */
const isText = (n: Node): boolean => (n.t === "lit" ? typeof n.v === "string" : choices(n).length > 0 && choices(n).every(isText));
const saysMoment = (n: Node): boolean => (n.t === "lit" ? typeof n.v === "string" && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(n.v) : isText(n) && choices(n).some(saysMoment));
/** What values are compared as. A day beside a moment is a moment too. Text alone says nothing: it may be a code. */
const together = (nodes: Node[], of: (n: Node) => Timed | null): Timed | null => {
  const types = nodes.map(of);
  return types.includes("datetime") || types.includes("either") ? "datetime" : !types.includes("date") ? null : nodes.some(saysMoment) ? "datetime" : "date";
};

/** What a text says by itself. */
const writtenAs = (text: string) => (isDate(text) ? "date" : "datetime");
/** The same for one of several texts. */
const spoken = (n: Node) => (saysMoment(n) ? "datetime" : "date");

/** The kind of what an expression gives, as far as the blueprint tells before looking at any value. null is anything that needs no care. */
type Kind = Timed | "boolean" | null;
function kindOf(n: Node, bp: Blueprint, collection: string | undefined, vars: Record<string, Var>, depth = 0): Kind {
  const of = (node: Node) => kindOf(node, bp, collection, vars, depth);
  if (n.t === "lit") return typeof n.v === "boolean" ? "boolean" : null;
  if (n.t === "unary") return n.op === "not" ? "boolean" : null;
  if (n.t === "binary") return CONDITIONS.has(n.op) ? "boolean" : null;
  if (n.t === "call") {
    if (YES_NO.has(n.name)) return "boolean";
    if (n.name === "today" || n.name === "date") return "date";
    if (n.name === "now") return "datetime";
    if (n.name === "add") {
      const [from, , unit] = n.args;
      if (unit?.t === "lit" && ["hours", "minutes"].includes(String(unit.v))) return "datetime";
      return !from ? null : isText(from) ? spoken(from) : of(from);
    }
    if (n.name === "min" || n.name === "max") return together(n.args, (a) => time(of(a)));
    // Text among times is a time too, or a word for none.
    const from = choices(n);
    const kinds = new Set(from.filter((a) => !isText(a)).map(of));
    const [kind = null] = kinds;
    if (kind && [...kinds].every(time) && (kinds.size > 1 || (kind === "date" && from.some(saysMoment)))) return "either";
    return kinds.size > 1 || (kind === "boolean" && from.some(isText)) ? null : kind;
  }
  if (n.t !== "path") return null;
  const { field, at, name } = fieldAt(n.path, bp, collection, vars);
  if (!field) return at && /^(created|updated)At$/.test(name) ? "datetime" : null;
  if (field.type === "date" || field.type === "datetime" || field.type === "boolean") return field.type;
  if (depth > COMPUTED_DEPTH) return null;
  if (field.type === "formula") return kindOf(parse(field.expr), bp, at, {}, depth + 1);
  return field.type === "rollup" && field.field && (field.op === "min" || field.op === "max") ? time(kindOf(parse(field.field), bp, field.from, {}, depth + 1)) : null;
}

/** The field that names with dots lead to, and the collection it is in. */
function fieldAt(names: string[], bp: Blueprint, collection: string | undefined, vars: Record<string, Var>): { field: Field | undefined; at: string | undefined; name: string } {
  const path = [...names];
  const variable = Object.hasOwn(vars, path[0]!) && path.length > 1 ? vars[path.shift()!] : undefined;
  let at = variable ? (variable.kind === "row" ? variable.collection : undefined) : collection;
  let fields = variable?.kind === "value" ? variable.fields : bp.collections[at ?? ""]?.fields;
  for (const [i, name] of path.entries()) {
    const field = fields && Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (i === path.length - 1) return { field, at, name };
    at = field?.type === "ref" ? field.to : undefined;
    fields = bp.collections[at ?? ""]?.fields;
  }
  return { field: undefined, at: undefined, name: "" };
}
/** The field an expression only names. undefined when it computes something. */
export function namedField(source: string, bp: Blueprint, collection?: string, vars: Record<string, Var> = {}): Field | undefined {
  const n = parse(source);
  return n.t === "path" ? fieldAt(n.path, bp, collection, vars).field : undefined;
}
const NOBODY = new Set(["ref", "number", "boolean", "date", "datetime", "file", "list", "rollup"]);
/** Why an expression can never give the id of a member, or null. */
export function namesNobody(source: string, bp: Blueprint, collection?: string, vars: Record<string, Var> = {}): string | null {
  const look = (n: Node): string | null => {
    if (n.t === "call" && CHOICES.has(n.name)) return choices(n).map(look).find(Boolean) ?? null;
    if (n.t === "lit") return n.v === null || typeof n.v === "string" ? null : `${String(n.v)} is not the id of a member`;
    if (n.t !== "path") return null;
    const { field } = fieldAt(n.path, bp, collection, vars);
    if (!field || !NOBODY.has(field.type)) return null;
    const own = field.type === "ref" ? Object.entries(bp.collections[field.to]?.fields ?? {}).filter(([, f]) => f.type === "member").map(([name]) => `${n.path.join(".")}.${name}`) : [];
    return `${n.path.join(".")} is a ${field.type}${field.type === "ref" ? ` to ${field.to}` : ""}, not a member${own.length ? `. Use ${own.join(" or ")}` : ""}`;
  };
  return look(parse(source));
}
/** An expression that says who, with every name written out in it as one of its answers turned into what it stands for. What a field holds is always an id. */
export function namesTurned(source: string, turn: (name: string) => string): Node {
  const look = (n: Node): Node => {
    if (n.t === "lit" && typeof n.v === "string" && n.v !== "") return { ...n, v: turn(n.v) };
    if (n.t !== "call" || !CHOICES.has(n.name)) return n;
    return { ...n, args: n.args.map((a, i) => (n.name === "if" && i === 0 ? a : look(a))) };
  };
  return look(parse(source));
}
/** The names written out in what says who, whether that is one or an expression. */
export function namesSaid(who: string | undefined): string[] {
  if (!who?.startsWith("=")) return who ? [who] : [];
  const found: string[] = [];
  namesTurned(who.slice(1), (name) => (found.push(name), name));
  return [...new Set(found)];
}
const time = (kind: Kind): Timed | null => (kind === "boolean" ? null : kind);
const timeType = (...of: Parameters<typeof kindOf>) => time(kindOf(...of));

/** Whether an expression answers yes or no. SQLite says 1 and 0, and what comes back should say true and false. */
export const isCondition = (source: string, bp: Blueprint, collection?: string, vars: Record<string, Var> = {}) => kindOf(parse(source), bp, collection, vars) === "boolean";

const computes = (n: Node): boolean => n.t === "binary" && ["+", "-", "*", "/"].includes(n.op);
const adds = (n: Node): boolean => n.t === "binary" && (n.op === "+" || n.op === "-");

function wholeField(bp: Blueprint, collection: string, name: string): boolean {
  const field = bp.collections[collection]?.fields[name];
  return name === "version" || (field?.type === "number" && !!field.integer) || (field?.type === "rollup" && (field.op === "count" || (!!field.field && wholeField(bp, field.from, field.field))));
}

/** Whether source is a field that always holds a whole number. */
const isWhole = (source: string, collection: string, bp: Blueprint) => /^\s*\w+\s*$/.test(source) && wholeField(bp, collection, source.trim());

/** A sum or an average of what source gives. */
export const summed = (source: string, collection: string, bp: Blueprint, sql: string) => (sql.startsWith("sum") && isWhole(source, collection, bp) ? sql : tidy(sql, true));

/**
 * When an expression asks only whether one field with several values has a value, where the records that do are listed. null when it asks anything else.
 * Counting there opens no record. It checks no permissions, so compile the expression too.
 */
export function listed(source: string, s: Scope): string | null {
  const node = parse(source);
  const [list, item] = node.t === "call" && node.name === "has" ? node.args : node.t === "binary" && node.op === "in" ? [node.right, node.left] : [];
  if (!s.row || !item || item.t !== "lit" || (typeof item.v !== "string" && typeof item.v !== "number") || list?.t !== "path" || list.path.length !== 1) return null;
  const { collection } = s.row;
  const [name] = list.path as [string];
  return holdsSeveral(s.blueprint.collections[collection]?.fields[name]) ? `${valuesOf(s.blueprint, collection, name)} WHERE value = ${s.params.add(item.v)}` : null;
}

/** The names an expression reads, as paths. */
export function pathsOf(source: string | Node): string[][] {
  const walk = (n: Node): string[][] =>
    n.t === "path" ? [n.path] : n.t === "call" ? n.args.flatMap(walk) : n.t === "list" ? n.items.flatMap(walk) : n.t === "unary" ? walk(n.arg) : n.t === "binary" ? [...walk(n.left), ...walk(n.right)] : [];
  return walk(typeof source === "string" ? parse(source) : source);
}

/** How much more the first is than the second, for two numbers or two times, and nothing for anything else. Nobody can write this name. */
const FAR = "-far";
/** What a rule is made of: parts that all have to hold, or any of them, down to those that are compared as a whole. */
export type Demand = { all: Demand[] } | { any: Demand[] } | { holds: Node; /** For a comparison of size: how far it is from being true, above 0. */ far: Node | null; reads: Node[] };
export function demandOf(rule: string | Node): Demand {
  const n = typeof rule === "string" ? parse(rule) : rule;
  if (n.t === "binary" && (n.op === "and" || n.op === "or")) {
    const parts = [demandOf(n.left), demandOf(n.right)];
    return n.op === "and" ? { all: parts } : { any: parts };
  }
  const paths = new Map(pathsOf(n).map((path) => [path.join("."), path]));
  const nothing = (node: Node) => node.t === "lit" && node.v === null;
  const asked = n.t === "unary" && n.op === "not" ? n.arg : n;
  // Empty or not is one or the other. Where it was not what it should be and is not now, nothing is worse.
  const either = (asked.t === "call" && asked.name === "empty") || (asked.t === "binary" && ["==", "!="].includes(asked.op) && (nothing(asked.left) || nothing(asked.right)));
  const far = either ? { t: "lit" as const, v: 0 } : n.t === "binary" && /^[<>]/.test(n.op) ? { t: "call" as const, name: FAR, args: n.op.startsWith("<") ? [n.left, n.right] : [n.right, n.left] } : null;
  return { holds: n, far, reads: [...paths.values()].map((path) => ({ t: "path" as const, path })) };
}

/** The two dates of "days(a, b)", as they are written, for a step that repeats over the days between them. null when it is anything else. */
export function daysOf(source: string): [string, string] | null {
  const node = parse(source);
  if (node.t !== "call" || node.name !== "days" || node.args.length !== 2) return null;
  const inner = source.slice(source.indexOf("(") + 1, source.lastIndexOf(")"));
  let depth = 0;
  for (const { 0: token, index } of inner.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[()[\],]/g)) {
    if (token === "(" || token === "[") depth++;
    else if (token === ")" || token === "]") depth--;
    else if (token === "," && !depth) return [inner.slice(0, index), inner.slice(index + 1)];
  }
  return null;
}

/** The list of functions, for describe and the documentation. */
export const FUNCTIONS = [
  "now('-2d') the current time, shifted by the argument (m h d w)",
  "today('+1d') today in the workspace's time zone",
  "date(x) the date of a time in the workspace's time zone",
  "time(x) as '09:30', in the workspace's time zone",
  "month(x) as '2026-12'",
  "year(x) as '2026'",
  "weekday(x) 1 for Monday to 7 for Sunday, in the workspace's time zone",
  "add(x, 3, 'days') adds to a date or time (minutes hours days months)",
  "days(a, b) days from a to b",
  "if(condition, a, b)",
  "coalesce(a, b) the first value that is not null",
  "min(a, b)",
  "max(a, b)",
  "empty(x) whether it is empty",
  "len(x) number of characters",
  "lower(x)",
  "upper(x)",
  "trim(x)",
  "abs(x)",
  "round(x, digits)",
  "floor(x)",
  "contains(text, part)",
  "startsWith(text, start)",
  "replace(text, part, new) with two texts in quotes, the new one no longer than the part",
  "has(field with multiple values, value)",
];
