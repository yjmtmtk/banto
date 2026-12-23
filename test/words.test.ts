import assert from "node:assert/strict";
import { test } from "node:test";
import { voice } from "../src/messages.ts";
import type { Blueprint } from "../src/types.ts";
import { type Slip, view } from "../src/view.ts";
import { namesAt } from "../src/words.ts";
import { preset } from "./helpers.ts";

const change = (path: string, before: unknown, after: unknown, old: Blueprint, next = old) =>
  ({ op: "apply", why: [], workspace: { name: "", timezone: "Asia/Tokyo" }, changes: [{ changes: [{ path, kind: "change", careful: true, before, after }] }], designs: [old, next] }) as unknown as Slip;
const booking = () => structuredClone(preset("booking")) as Blueprint;
const asks = (lang: string, from: unknown, to: unknown, bp = booking(), next = bp) =>
  view(change("actions.cancel_booking", { ask: from }, { ask: to }, bp, next), voice(lang)).sections[0]!.rows[0]!;

test("a condition is shown in words, with the labels and units of the workspace, next to how it is written", () => {
  assert.deepEqual(asks("ja", "input.refund > 5000", "input.refund > 20000"), {
    label: "人に確かめる条件", before: "返金額が5,000 円を超えるとき", after: "返金額が20,000 円を超えるとき", code: "input.refund > 5000 → input.refund > 20000",
  });
  assert.equal(asks("en", "input.refund > 5000", "input.refund > 20000").after, "when 返金額 is more than 20,000 円");
  const says = (to: unknown) => asks("ja", null, to).after;
  assert.equal(says("5000 < input.refund and state == 'confirmed'"), "返金額が5,000 円を超える、かつ、状態が「確定」であるとき");
  assert.equal(says("state in ['requested', 'confirmed'] or input.refund != 0"), "状態が「申し込み」、「確定」のどれかである、または、返金額が0 円でないとき");
  assert.equal(says("input.refund >= 0.0000001"), "返金額が0.0000001 円以上であるとき");
  assert.equal(says("note == null"), "連絡事項が空であるとき");
  assert.equal(says(true), "毎回");
  assert.equal(asks("ja", true, null).before, "毎回");
});

test("what cannot be said exactly stays as it is written", () => {
  const says = (to: string, bp?: Blueprint, next?: Blueprint) => asks("ja", null, to, bp, next);
  for (const source of [
    "abs(input.refund) > 5000", "input.refund * 2 > 5000", "input.refund > 1 and state == 'confirmed' or seats > 3", "not (input.refund > 1)",
    "session.price > 100", "createdAt < now('-2d')", "state == 'unknown'", "input.refund == '5000'", "refund > 5000", "missing > 1", "state > 'a'", "note == ''",
  ]) assert.deepEqual([says(source).after, says(source).code], [source, undefined], source);
  // One side only in words would be hard to compare.
  assert.deepEqual(asks("ja", "input.refund > 5000", "abs(input.refund) > 5000"), { label: "人に確かめる条件", before: "input.refund > 5000", after: "abs(input.refund) > 5000" });
  // A label changed at the same time, or shared by two fields, must not make the words lie.
  const next = booking();
  (next.actions!.cancel_booking!.input!.refund as { label: string }).label = "値引き（円）";
  assert.equal(says("input.refund > 5000", booking(), next).after, "input.refund > 5000");
  const twins = booking();
  twins.collections.bookings!.fields.seats!.label = "メモ";
  twins.collections.bookings!.fields.amount!.label = "メモ";
  assert.equal(says("seats > 1 and amount > 2", twins).after, "seats > 1 and amount > 2");
  assert.equal(namesAt(["hooks", "x", "when"], booking()), null);
});

test("something new is listed item by item, and nothing in it is left out", () => {
  const bp = booking();
  const rows = view(change("roles.helper", null, { label: "手伝い", can: { bookings: { update: { ask: "seats > 5" } } }, run: {} }, bp), voice("ja")).sections[0]!.rows;
  assert.deepEqual(rows.map((r) => [r.label, r.before, r.after]), [["表示名", null, "手伝い"], ["人に確かめる条件（can.bookings.update.ask）", null, "人数が5を超えるとき"], ["run", null, "{}"]]);
});
