import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ObantoError } from "../src/errors.ts";
import { compile, keptOf, type Scope, scope, table } from "../src/expr.ts";
import { height } from "../src/height.ts";
import { openDb } from "../src/node.ts";
import { call, type Op } from "../src/ops.ts";
import { spell, spelled } from "../src/search.ts";
import { type Db, Params } from "../src/sql.ts";
import { Workspace } from "../src/workspace.ts";
import type { Actor, Blueprint, Data } from "../src/types.ts";

/** The command line, to run as a program of its own. */
export const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

export const preset = (name: string) =>
  JSON.parse(readFileSync(new URL(`../blueprints/ja/${name}.json`, import.meta.url), "utf8")) as Blueprint;

export const owner: Actor = { id: "owner", name: "旦那", role: "owner", kind: "person" };
export const banto: Actor = { id: "banto", name: "番頭", role: "banto", kind: "agent" };
export const as = (role: string, id = role, kind: Actor["kind"] = "person"): Actor => ({ id, name: id, role, kind });

/** Makes a workspace one that is in use: from here on, changes that need a person ask. */
export const inUse = (workspace: Workspace) => void workspace.db.all("INSERT INTO passkeys(id,member,public_key,site,label,created_at) VALUES('k','owner','','else.where','phone','2026-01-01')");

/** Durable Objects refuse what node:sqlite still runs. Every statement of every test has to stay below their limits. */
function asOnCloudflare<T extends Db>(db: T): T {
  const seen = new Set<string>();
  const check = (sql: string, count: number) => {
    if (seen.has(sql)) return;
    seen.add(sql);
    assert.ok(sql.length <= 100_000, `a statement of ${sql.length} characters: ${sql.slice(0, 200)}`);
    assert.ok(count <= 100, `a statement with ${count} parameters: ${sql.slice(0, 200)}`);
    assert.ok(sql.split(/\bUNION\b/).length <= 5, `too many SELECTs in one: ${sql.slice(0, 200)}`);
    assert.ok(sql.length < 200 || height(sql) <= 100, `an expression ${height(sql)} high: ${sql.slice(0, 2000)}`);
  };
  return { ...db, all: (sql, ...params) => (check(sql, params.length), db.all(sql, ...params)) };
}

/** An index makes an answer faster, never another one. SQLite itself has got that wrong, so whatever a test reads from records is read without indexes too. */
function sameWithoutIndexes<T extends Db>(db: T): T {
  const seen = new Set<string>();
  const sorted = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
  return { ...db, all: (sql, ...params) => {
    const rows = db.all(sql, ...params);
    const plain = sql.replace(/\b(FROM|JOIN) ("c_\w+")( (?!WHERE|ORDER|GROUP|LIMIT|CROSS|LEFT|JOIN|ON\b)\w+)?/g, "$1 $2$3 NOT INDEXED");
    const key = sql + JSON.stringify(params);
    if (plain !== sql && /^\s*(SELECT|WITH)/.test(sql) && !seen.has(key)) {
      seen.add(key);
      assert.deepEqual(sorted(rows), sorted(db.all(plain, ...params)), `other answers without indexes: ${sql.slice(0, 2000)}`);
    }
    return rows;
  } };
}

/** Every total that is kept has to be what counting the records gives, whatever was written, to the last digit. */
export function assertTotals(db: Db, blueprint: Blueprint) {
  for (const { collection, name } of keptOf(blueprint).values()) {
    const params = new Params();
    const value = (more: Partial<Scope>) => compile(name, scope({ blueprint, params, now: new Date(0), row: { collection, alias: "r" }, ...more }));
    const sql = `SELECT id, ${value({})} AS kept, ${value({ totals: () => null })} AS counted FROM ${table(collection)} r`;
    for (const { id, kept, counted } of sql.includes("?1") ? db.all(sql, params.json) : db.all(sql)) assert.equal(kept, counted, `${collection}.${name} of ${id}`);
  }
}

/** What is kept of the texts of records for searching has to be what they say now, whatever wrote them last. */
export function assertSpelled(db: Db, blueprint: Blueprint) {
  for (const [name, c] of Object.entries(blueprint.collections)) {
    if (!spelled(c)) continue;
    const waits = db.all("SELECT 1 FROM meta WHERE key = ? AND json_extract(value,'$.after') IS NOT NULL", `words:${name}`).length > 0;
    for (const { id, data, plain, deleted_at } of db.all(`SELECT id, data, plain, deleted_at FROM ${table(name)}`)) {
      // What is not read in yet holds nothing, or what is right.
      if (plain === null && waits) continue;
      assert.equal(plain, deleted_at === null ? spell(c, JSON.parse(String(data)) as Data).plain : null, `${name}/${id} is kept as it was`);
    }
  }
}

/** A workspace in memory with a clock moved by hand. */
export function open(blueprint?: Blueprint | Data, start = "2026-12-23T00:00:00.000Z") {
  const clock = { now: new Date(start) };
  const plain = openDb(":memory:");
  const db = sameWithoutIndexes(asOnCloudflare(plain));
  const workspace = new Workspace(db, () => new Date(clock.now));
  workspace.people.open();
  if (blueprint) call(workspace, owner, "apply", { blueprint });
  return {
    workspace,
    db,
    clock,
    // biome-ignore lint: tests do not need the exact shape of results
    do: (actor: Actor, op: string, input: Data = {}) => {
      try {
        return call(workspace, actor, op, input) as any;
      } finally {
        assertTotals(plain, workspace.blueprint);
        assertSpelled(plain, workspace.blueprint);
      }
    },
    member: (id: string, role: string, kind: "person" | "agent" = "person") => {
      call(workspace, owner, "save_member", { id, role, kind });
      return as(role, id, kind);
    },
    advance: (ms: number) => void (clock.now = new Date(clock.now.getTime() + ms)),
  };
}

export function refuses(code: string, fn: () => unknown, message?: RegExp): ObantoError {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof ObantoError, `expected ${code}, got ${caught ? String(caught) : "no error"}`);
  assert.equal(caught.code, code, `${caught.message} ${JSON.stringify(caught.details ?? "")}`);
  if (message) assert.match(caught.message, message);
  return caught;
}

/** Stands in for a device. Answers in the same form as a real one, with a key of its own. */
export function device(origin: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16);
  const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
  const hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest();
  const answer = (type: string, challenge: string, flags = 5, from = origin) => {
    const clientData = JSON.stringify({ type, challenge: b64(challenge), origin: from });
    const authData = Buffer.concat([hash(new URL(origin).hostname), Buffer.from([flags]), Buffer.alloc(4), ...(type.endsWith("create") ? [Buffer.alloc(16), Buffer.from([0, id.length]), id] : [])]);
    return { id: b64(id), clientData: b64(clientData), authData: b64(authData), signature: b64(sign("SHA256", Buffer.concat([authData, hash(clientData)]), privateKey)) };
  };
  return {
    create: (challenge: string) => ({ ...answer("webauthn.create", challenge), publicKey: b64(publicKey.export({ format: "der", type: "spki" })) }),
    get: (challenge: string, flags?: number, from?: string) => answer("webauthn.get", challenge, flags, from),
  };
}

/** The required arguments in every combination, each with none, one and two of the others. */
export function* attempts(op: Op, values: Record<string, unknown[]>): Generator<Data> {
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
