import { fail } from "./errors.ts";
import type { Params } from "./sql.ts";
import { duration, localDate, offsetMinutes } from "./time.ts";
import {
  type Actor,
  type Blueprint,
  type Data,
  type Field,
  isSystemField,
  SYSTEM_FIELDS,
} from "./types.ts";

/**
 * Banto の式。権限の行条件、業務の決まり、計算項目、検索条件を、すべてこの 1 つの言語で書く。
 *
 * 評価器は持たず、必ず SQL に変換して SQLite に計算させる。JavaScript 側にも評価器があると、
 * null や型の扱いの差から「一覧では見えないのに操作はできる」ような穴が生まれるため。
 */

export type Node =
  | { t: "lit"; v: string | number | boolean | null }
  | { t: "list"; items: Node[] }
  | { t: "path"; path: string[] }
  | { t: "call"; name: string; args: Node[] }
  | { t: "unary"; op: "not" | "-"; arg: Node }
  | { t: "binary"; op: string; left: Node; right: Node };

const TOKEN =
  /\s*(?:(\d+(?:\.\d+)?)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)|(==|!=|<=|>=|&&|\|\||[-+*\/%<>()[\],!&]))/y;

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

const broken = (source: string, why: string, hint?: string) =>
  fail("invalid", `式「${source}」を読めません: ${why}`, hint);

interface Token {
  kind: "number" | "string" | "name" | "op" | "end";
  text: string;
}

function tokenize(source: string): Token[] {
  if (source.length > MAX_LENGTH) broken(source.slice(0, 40) + "…", `${MAX_LENGTH} 文字までです`);
  const tokens: Token[] = [];
  let at = 0;
  while (source.slice(at).trim() !== "") {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(source);
    if (!m) {
      const rest = source.slice(at).trim();
      return broken(
        source,
        `「${rest.slice(0, 12)}」の位置`,
        rest.startsWith("=") ? "等しいかどうかは == で比べます。" : undefined,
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
  tokens.push({ kind: "end", text: "式の終わり" });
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
    if (!isOp(text)) broken(source, `「${text}」が必要ですが「${peek().text}」があります`);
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
      if (token.text === "-") return { t: "unary", op: "-", arg: primary() };
    }
    return broken(source, `「${token.text}」は、ここに書けません`);
  }

  function unary(): Node {
    if (isOp("not")) {
      i++;
      // not は比較より弱く、and より強い: not a == b は not (a == b)
      return { t: "unary", op: "not", arg: binary(3) };
    }
    return primary();
  }

  function binary(min: number): Node {
    if (++depth > MAX_DEPTH) broken(source, "入れ子が深すぎます");
    let left = unary();
    for (;;) {
      const token = peek();
      const level = token.kind === "op" ? PRECEDENCE[token.text] : undefined;
      if (level === undefined || level < min) break;
      i++;
      const right = binary(level + 1);
      if (level === 4 && peek().kind === "op" && PRECEDENCE[peek().text] === 4)
        broken(source, "比較は続けて書けません", "a < b and b < c のように分けてください。");
      left = { t: "binary", op: token.text, left, right };
    }
    depth--;
    return left;
  }

  const node = binary(0);
  if (peek().kind !== "end") broken(source, `「${peek().text}」が余分です`);
  if (cache.size > 2000) cache.clear();
  cache.set(source, node);
  return node;
}

/** 式から見える名前。row は「いま見ている 1 件」、vars は actor. や input. などの接頭辞つきの値。 */
export type Var =
  | { kind: "row"; collection: string; id: string | null }
  | { kind: "value"; value: Data; fields?: Record<string, Field> };

export interface Scope {
  blueprint: Blueprint;
  params: Params;
  now: Date;
  row?: { collection: string; alias: string };
  vars: Record<string, Var>;
  /** 利用者が書いた式に使う。読めない項目に触れたら投げる。計算項目の中身までは追わない。 */
  guard?: (collection: string, field: string) => void;
  /** 利用者が書いた式で参照をたどるとき、たどった先にも行の権限を掛ける。 */
  policy?: (collection: string, alias: string) => string | null;
  state: { aliases: number; depth: number };
}

export function scope(
  base: Pick<Scope, "blueprint" | "params" | "now"> & Partial<Scope>,
): Scope {
  return { vars: {}, state: { aliases: 0, depth: 0 }, ...base };
}

export function actorVar(actor: Actor): Var {
  return {
    kind: "value",
    value: { id: actor.id, name: actor.name, role: actor.role, kind: actor.kind },
    fields: { id: { type: "text" }, name: { type: "text" }, role: { type: "text" }, kind: { type: "text" } },
  };
}

export const table = (collection: string) => `"c_${collection}"`;
export const column = (alias: string, field: string) =>
  isSystemField(field)
    ? `${alias}.${SYSTEM_FIELDS[field]}`
    : `json_extract(${alias}.data,'$.${field}')`;

/**
 * 項目（json_extract）の索引は、相手が TEXT の列だと使われない。SQLite が、比べる前に項目の側を文字に直そうとするため。
 * 列の側に + を付けると型の決まりが外れ、索引が使える。子の表が大きいほど効く。
 */
const isField = (sql: string) => /^json_extract\(\w+\.data,'\$\.\w+'\)$/.test(sql);
const plain = (sql: string, other: string) => (isField(other) && !sql.startsWith("json_extract(") ? `+${sql}` : sql);

const zoneOf = (s: Scope) => s.blueprint.timezone ?? "UTC";

export function compile(source: string, s: Scope): string {
  const node = parse(source);
  const unknown = (what: string, names: string[]) =>
    broken(source, what, names.length ? `使える名前: ${names.join(", ")}` : undefined);

  /** 計算項目と、その中で使う式。書いた人の権限ではなく、設計図の権限で計算する。 */
  function computed(collection: string, alias: string, name: string, field: Field): string {
    if (++s.state.depth > 12) broken(source, `計算項目 ${collection}.${name} が循環しています`);
    const { guard: _, policy: __, ...trusted } = s;
    const inner = (row: Scope["row"]): Scope => ({ ...trusted, vars: {}, ...(row ? { row } : {}) });
    let sql: string;
    if (field.type === "formula") sql = `(${compile(field.expr, inner({ collection, alias }))})`;
    else if (field.type === "rollup") {
      const child = `t${++s.state.aliases}`;
      const childScope = inner({ collection: field.from, alias: child });
      const value = field.field ? compile(field.field, childScope) : "1";
      const total =
        field.op === "count" ? "count(*)" : field.op === "sum" ? `coalesce(sum(${value}),0)` : `${field.op}(${value})`;
      const where = field.where ? ` AND (${compile(field.where, childScope)})` : "";
      sql =
        `(SELECT ${total} FROM ${table(field.from)} ${child} WHERE ${column(child, field.via)} IS +${alias}.id` +
        ` AND ${child}.deleted_at IS NULL${where})`;
    } else return fail("internal", "計算項目ではありません");
    s.state.depth--;
    return sql;
  }

  /** collection の 1 件（alias）から、参照をたどって値を取り出す。 */
  function fromRow(collection: string, alias: string, path: string[]): string {
    const [name, ...rest] = path as [string, ...string[]];
    const fields = s.blueprint.collections[collection]?.fields ?? {};
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (!field && !isSystemField(name))
      return unknown(`${collection} に ${name} という項目はありません`, Object.keys(fields));
    s.guard?.(collection, name);
    const value =
      field && (field.type === "formula" || field.type === "rollup")
        ? computed(collection, alias, name, field)
        : column(alias, name);
    if (!rest.length) return value;
    if (field?.type !== "ref" || field.multiple)
      return broken(source, `${name} は 1 件への参照ではないので、${rest.join(".")} をたどれません`);
    return follow(field.to, value, rest);
  }

  function follow(collection: string, id: string, rest: string[]): string {
    const alias = `t${++s.state.aliases}`;
    const policy = s.policy?.(collection, alias);
    return (
      `(SELECT ${fromRow(collection, alias, rest)} FROM ${table(collection)} ${alias}` +
      ` WHERE ${alias}.id = ${id} AND ${alias}.deleted_at IS NULL${policy ? ` AND (${policy})` : ""})`
    );
  }

  function resolve(path: string[]): string {
    const [head, ...rest] = path as [string, ...string[]];
    const variable = Object.hasOwn(s.vars, head) ? s.vars[head] : undefined;
    if (variable && rest.length) {
      if (variable.kind === "row") return follow(variable.collection, s.params.add(variable.id), rest);
      const [name, ...deeper] = rest as [string, ...string[]];
      const field = variable.fields?.[name];
      if (variable.fields && !field)
        return unknown(`${head} に ${name} はありません`, Object.keys(variable.fields).map((n) => `${head}.${n}`));
      const value = Object.hasOwn(variable.value, name) ? variable.value[name] : null;
      if (!deeper.length) return s.params.add(value);
      if (field?.type === "ref" && !field.multiple) return follow(field.to, s.params.add(value), deeper);
      return broken(source, `${head}.${name} から ${deeper.join(".")} はたどれません`);
    }
    if (s.row) return fromRow(s.row.collection, s.row.alias, path);
    return unknown(`${path.join(".")} という名前はありません`, Object.keys(s.vars).map((n) => `${n}.…`));
  }

  /** 並びを、1 行ずつ読める形にする。 */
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
    return `json_each(coalesce(${emit(arg)},'[]'))`;
  }

  function call(name: string, args: Node[]): string {
    const arity = (min: number, max = min) => {
      if (args.length < min || args.length > max)
        broken(source, `${name}() の引数は ${min === max ? min : `${min}〜${max}`} 個です`);
    };
    const arg = (n: number) => emit(args[n]!);
    const shifted = () => {
      arity(0, 1);
      if (!args.length) return s.now;
      const node = args[0]!;
      const ms = node.t === "lit" && typeof node.v === "string" ? duration(node.v) : null;
      if (ms === null) return broken(source, `${name}() には '-2d' や '30m' のような長さを書きます`);
      return new Date(s.now.getTime() + ms);
    };
    switch (name) {
      case "now":
        return s.params.add(shifted().toISOString());
      case "today":
        return s.params.add(localDate(shifted(), zoneOf(s)));
      case "date": {
        arity(1);
        const value = arg(0);
        const minutes = offsetMinutes(s.now, zoneOf(s));
        return `(CASE WHEN length(${value}) = 10 THEN ${value} ELSE date(${value},'${minutes} minutes') END)`;
      }
      case "month":
        arity(1);
        return `substr(${call("date", args)},1,7)`;
      case "year":
        arity(1);
        return `substr(${call("date", args)},1,4)`;
      case "add": {
        arity(3);
        const unit = args[2]!;
        if (unit.t !== "lit" || !["minutes", "hours", "days", "months"].includes(String(unit.v)))
          broken(source, "add(日時, 数, 単位) の単位は 'minutes' 'hours' 'days' 'months' です");
        const step = `(${arg(1)}) || ' ${(unit as { v: string }).v}'`;
        const value = arg(0);
        return `(CASE WHEN length(${value}) = 10 THEN date(${value},${step}) ELSE strftime('%Y-%m-%dT%H:%M:%fZ',${value},${step}) END)`;
      }
      case "days":
        arity(2);
        return `(julianday(${arg(1)}) - julianday(${arg(0)}))`;
      case "if":
        arity(3);
        return `(CASE WHEN ${arg(0)} THEN ${arg(1)} ELSE ${arg(2)} END)`;
      case "coalesce":
        arity(2, 8);
        return `coalesce(${args.map(emit).join(",")})`;
      case "min":
      case "max":
        arity(2, 8);
        return `${name}(${args.map(emit).join(",")})`;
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
        return `round(${args.map(emit).join(",")})`;
      case "floor":
        arity(1);
        return `(CAST(${arg(0)} AS INTEGER) - (${arg(0)} < CAST(${arg(0)} AS INTEGER)))`;
      case "contains":
        arity(2);
        return `(instr(lower(${arg(0)}),lower(${arg(1)})) > 0)`;
      case "startsWith":
        arity(2);
        return `(instr(${arg(0)},${arg(1)}) = 1)`;
      case "has":
        arity(2);
        return `EXISTS(SELECT 1 FROM ${rowsOf(args[0]!)} j WHERE j.value IS ${arg(1)})`;
      default:
        return unknown(`${name}() という関数はありません`, FUNCTIONS.map((f) => f.split(" ")[0]!));
    }
  }

  function emit(n: Node): string {
    switch (n.t) {
      case "lit":
        if (n.v === null) return "NULL";
        return s.params.add(typeof n.v === "boolean" ? Number(n.v) : n.v);
      case "list":
        return broken(source, "[…] は in の右側にだけ書けます");
      case "path":
        return resolve(n.path);
      case "call":
        return call(n.name, n.args);
      case "unary":
        return n.op === "not" ? `(NOT (${emit(n.arg)}))` : `(-(${emit(n.arg)}))`;
      case "binary": {
        if (n.op === "in") {
          const left = emit(n.left);
          if (n.right.t === "list") {
            if (!n.right.items.length) return "0";
            return `(${left} IN (${n.right.items.map(emit).join(",")}))`;
          }
          return `EXISTS(SELECT 1 FROM ${rowsOf(n.right)} j WHERE j.value IS ${left})`;
        }
        const a = emit(n.left);
        const b = emit(n.right);
        const compares = /^[=!<>]/.test(n.op);
        const left = compares ? plain(a, b) : a;
        const right = compares ? plain(b, a) : b;
        if (n.op === "==") return `(${left} IS ${right})`;
        if (n.op === "!=") return `(${left} IS NOT ${right})`;
        if (n.op === "&") return `(coalesce(${left},'') || coalesce(${right},''))`;
        if (n.op === "/") return `(${left} * 1.0 / ${right})`;
        return `(${left} ${n.op === "and" ? "AND" : n.op === "or" ? "OR" : n.op} ${right})`;
      }
    }
  }
  return emit(node);
}

/** describe と文書に載せる関数の一覧。 */
export const FUNCTIONS = [
  "now('-2d') いま。引数で前後にずらす（m h d w）",
  "today('+1d') 店の地域の今日",
  "date(x) 日時を店の地域の日付にする",
  "month(x) '2026-12' の形",
  "year(x) '2026' の形",
  "add(x, 3, 'days') 日付や日時に足す（minutes hours days months）",
  "days(a, b) a から b までの日数",
  "if(条件, a, b)",
  "coalesce(a, b) 最初の空でない値",
  "min(a, b)",
  "max(a, b)",
  "empty(x) 空かどうか",
  "len(x) 文字数",
  "lower(x)",
  "upper(x)",
  "trim(x)",
  "abs(x)",
  "round(x, 桁)",
  "floor(x)",
  "contains(文字列, 部分)",
  "startsWith(文字列, 先頭)",
  "has(複数の値を持つ項目, 値)",
];
