import { askNotes } from "./blueprint.ts";
import { fail } from "./errors.ts";
import { FUNCTIONS } from "./expr.ts";
import { active } from "./plugin.ts";
import type { Shop } from "./shop.ts";
import type { Actor, Data, Field, Grant } from "./types.ts";

/** その人から見た店。見えないコレクション、項目、操作は、名前も出さない。 */
export function describe(shop: Shop, actor: Actor, only?: string) {
  const bp = shop.blueprint;
  const collections: Record<string, Data> = {};
  for (const [name, c] of Object.entries(bp.collections)) {
    if (only && name !== only) continue;
    const verbs = (["read", "create", "update", "delete"] as const).map((v) => [v, shop.grant(actor, name, v)] as const).filter(([, g]) => g);
    if (!verbs.length) continue;
    const readable = shop.readable(actor, name);
    const writes = verbs.some(([v]) => v === "create" || v === "update");
    const fields = Object.fromEntries(
      Object.entries(c.fields)
        .filter(([f]) => readable.has(f) || verbs.some(([v, g]) => v !== "read" && (g!.fields ? g!.fields.includes(f) : !readable.size)))
        .map(([f, def]) => [f, short(def)]),
    );
    collections[name] = {
      ...(c.label ? { label: c.label } : {}),
      ...(c.description ? { description: c.description } : {}),
      fields,
      can: Object.fromEntries(verbs.map(([v, g]) => [v, allowance(g!)])),
      ...(c.ask ? { ask: c.ask } : {}),
      ...(writes && c.rules?.length ? { rules: c.rules.map((r) => r.message) } : {}),
    };
  }
  if (only && !collections[only]) fail("not_found", `コレクション「${only}」はありません`, `使えるもの: ${Object.keys(describe(shop, actor).collections).join(", ")}`);
  const actions = Object.fromEntries(
    Object.entries(bp.actions ?? {}).flatMap(([name, a]) => {
      const grant = shop.runGrant(actor, name);
      if (!grant || (only && a.on !== only)) return [];
      return [[name, {
        ...(a.label ? { label: a.label } : {}),
        ...(a.description ? { description: a.description } : {}),
        ...(a.on ? { on: a.on } : {}),
        ...(a.input ? { input: Object.fromEntries(Object.entries(a.input).map(([n, f]) => [n, short(f)])) } : {}),
        ...(a.require?.length ? { requires: a.require.map((r) => r.message) } : {}),
        ...(grant.ask || a.ask ? { ask: [grant.ask, a.ask].filter(Boolean).length > 1 ? [grant.ask, a.ask] : (grant.ask ?? a.ask) } : {}),
      }]];
    }),
  );
  return {
    shop: { name: bp.name, ...(bp.description ? { description: bp.description } : {}), timezone: bp.timezone ?? "UTC" },
    you: { id: actor.id, name: actor.name, role: actor.role, kind: actor.kind, ...(actor.kind === "agent" && shop.sessionOf(actor.connection) ? { confirmsInChatUntil: shop.sessionOf(actor.connection)!.until } : {}) },
    collections,
    actions,
    ...(!only && ["owner", "banto"].includes(actor.role) && askNotes(bp).length ? { attention: askNotes(bp) } : {}),
    ...(!only && shop.plugins.length && ["owner", "banto"].includes(actor.role) ? { plugins: plugins(shop) } : {}),
    ...(only ? {} : {
      notes: [
        "日時は UTC の ISO 8601 で返る。時差のない日時を送ると、店の地域の時刻として扱う。",
        "locked の項目は actions でだけ変えられる。formula と rollup は自動で計算される。",
        "ask が付いたものは、呼ぶと伺いになり、人が認めるまで実行されない。",
      ],
      expressions: `比較 == != < <= > >=、and or not、in ['a','b']、四則、& で文字をつなぐ。参照は session.title のようにたどれる。関数: ${FUNCTIONS.join(" / ")}`,
    }),
  };
}

/** 足した部品のあらましと、まだ足していない部品の使いどき。 */
function plugins(shop: Shop): Data {
  const using = active(shop.plugins, shop.blueprint);
  const others = shop.plugins.filter((p) => !using.some((u) => u.plugin === p));
  return {
    ...Object.fromEntries(using.map(({ plugin, config }) => [plugin.name, { ...plugin.describe?.(config), ...(shop.base ? { url: shop.base } : {}) }])),
    ...(others.length ? { canAdd: Object.fromEntries(others.map((p) => [p.name, p.summary])) } : {}),
  };
}

function allowance(grant: Grant): true | Data {
  const out: Data = {};
  if (grant.where) out.where = grant.where;
  if (grant.fields) out.fields = grant.fields;
  if (grant.ask) out.ask = grant.ask;
  return Object.keys(out).length ? out : true;
}

function short(field: Field): Data {
  if (field.type === "formula" || field.type === "rollup")
    return { type: "computed", ...(field.label ? { label: field.label } : {}), ...(field.description ? { description: field.description } : {}) };
  if (field.type === "list") return { ...field, fields: Object.fromEntries(Object.entries(field.fields).map(([n, f]) => [n, short(f)])) };
  return { ...field };
}
