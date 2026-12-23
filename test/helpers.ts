import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BantoError } from "../src/errors.ts";
import { openDb } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { Shop } from "../src/shop.ts";
import type { Actor, Blueprint, Data } from "../src/types.ts";

export const preset = (name: string) =>
  JSON.parse(readFileSync(new URL(`../blueprints/${name}.json`, import.meta.url), "utf8")) as Blueprint;

export const owner: Actor = { id: "owner", name: "旦那", role: "owner", kind: "person" };
export const banto: Actor = { id: "banto", name: "番頭", role: "banto", kind: "agent" };
export const as = (role: string, id = role, kind: Actor["kind"] = "person"): Actor => ({ id, name: id, role, kind });

/** 時計を手で進められる、メモリ上の店。 */
export function open(blueprint?: Blueprint | Data, start = "2026-12-23T00:00:00.000Z") {
  const clock = { now: new Date(start) };
  const db = openDb(":memory:");
  const shop = new Shop(db, () => new Date(clock.now));
  shop.open();
  if (blueprint) call(shop, owner, "apply", { blueprint });
  return {
    shop,
    db,
    clock,
    // biome-ignore lint: テストでは結果の形を緩く扱う
    do: (actor: Actor, op: string, input: Data = {}) => call(shop, actor, op, input) as any,
    member: (id: string, role: string, kind: "person" | "agent" = "person") => {
      call(shop, owner, "save_member", { id, role, kind });
      return as(role, id, kind);
    },
    advance: (ms: number) => void (clock.now = new Date(clock.now.getTime() + ms)),
  };
}

export function refuses(code: string, fn: () => unknown, message?: RegExp): BantoError {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof BantoError, `${code} になるはずが、${caught ? String(caught) : "通った"}`);
  assert.equal(caught.code, code, `${caught.message} ${JSON.stringify(caught.details ?? "")}`);
  if (message) assert.match(caught.message, message);
  return caught;
}
