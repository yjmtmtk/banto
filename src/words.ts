import type { Node } from "./expr.ts";
import { parse } from "./expr.ts";
import type { Messages, Voice } from "./messages.ts";
import type { Action, Blueprint, Data } from "./types.ts";

/**
 * Puts a simple condition into words, for a person who does not read expressions.
 * They approve what they see, so the words must mean exactly the same as the condition.
 * Anything this cannot say exactly returns null, and the page shows the expression itself.
 */
export type Named = { label?: string; type?: string; labels?: Record<string, string>; options?: string[]; multiple?: boolean };
export type Names = (path: string[]) => { def: Named; before: boolean } | null;

const NUMBERS = new Set(["number", "formula", "rollup"]);
const COMPARE: Record<string, keyof Messages> = { "==": "if_eq", "!=": "if_ne", ">": "if_gt", ">=": "if_ge", "<": "if_lt", "<=": "if_le" };
const FLIP: Record<string, string> = { ">": "<", "<": ">", ">=": "<=", "<=": ">=", "==": "==", "!=": "!=" };

export function inWords(source: string, names: Names, speak: Voice, show: { label: (def: Named) => string; value: (def: Named, v: unknown) => string }): string | null {
  const { t } = speak;
  const labels = new Map<string, string>();
  class Unsaid extends Error {}
  const no = (): never => {
    throw new Unsaid();
  };

  function field(n: Node): { def: Named; text: string } {
    if (n.t !== "path") return no();
    const found = names(n.path) ?? no();
    if (!found.def.label) return no();
    const text = found.before ? t("if_before", { a: show.label(found.def) }) : show.label(found.def);
    // Two fields that read the same cannot be told apart in words.
    const path = n.path.join(".");
    if (labels.has(text) && labels.get(text) !== path) no();
    labels.set(text, path);
    return { def: found.def, text };
  }
  function literal(def: Named, n: Node): string {
    const v = n.t === "lit" ? n.v : n.t === "unary" && n.op === "-" && n.arg.t === "lit" && typeof n.arg.v === "number" ? -n.arg.v : no();
    if (typeof v === "number") return NUMBERS.has(def.type ?? "") ? show.value(def, v) : no();
    if (typeof v !== "string" || !v.trim()) return no();
    if (def.type === "select") {
      const reads = (o: string) => def.labels?.[o] ?? o;
      if (!def.options?.includes(v) || def.options.filter((o) => reads(o) === reads(v)).length > 1) return no();
      return t("quote", { v: reads(v).replace(/[「」“”]/g, no) });
    }
    return def.type === "text" ? t("quote", { v: v.replace(/[「」“”]/g, no) }) : no();
  }
  function compare(op: string, left: Node, right: Node): string {
    if (left.t !== "path") return right.t === "path" ? compare(FLIP[op]!, right, left) : no();
    const a = field(left);
    if (a.def.multiple) return no();
    if (right.t === "lit" && right.v === null) return op === "==" ? t("if_empty", { a: a.text }) : op === "!=" ? t("if_filled", { a: a.text }) : no();
    if (a.def.type === "boolean") {
      if (right.t !== "lit" || typeof right.v !== "boolean" || (op !== "==" && op !== "!=")) return no();
      return t(COMPARE[op]!, { a: a.text, b: t("quote", { v: t(right.v ? "yes" : "no") }) });
    }
    if (op !== "==" && op !== "!=" && !NUMBERS.has(a.def.type ?? "")) return no();
    if (right.t === "path") {
      const b = field(right);
      if (b.def.type !== a.def.type || b.def.multiple) return no();
      return t(COMPARE[op]!, { a: a.text, b: b.text });
    }
    return t(COMPARE[op]!, { a: a.text, b: literal(a.def, right) });
  }
  function say(n: Node, inside?: string): string {
    if (n.t === "path") {
      const a = field(n);
      return a.def.type === "boolean" ? t("if_eq", { a: a.text, b: t("quote", { v: t("yes") }) }) : no();
    }
    if (n.t !== "binary") return no();
    if (n.op === "and" || n.op === "or") {
      // "a and b or c" can be read two ways once it is a sentence.
      if (inside && inside !== n.op) return no();
      return `${say(n.left, n.op)}${t(n.op === "and" ? "if_and" : "if_or")}${say(n.right, n.op)}`;
    }
    if (n.op === "in") {
      const a = field(n.left);
      if (n.right.t !== "list" || !n.right.items.length || a.def.multiple) return no();
      return t("if_in", { a: a.text, b: n.right.items.map((i) => literal(a.def, i)).join(t("comma")) });
    }
    return COMPARE[n.op] ? compare(n.op, n.left, n.right) : no();
  }
  try {
    const node = parse(source);
    if (node.t === "lit") return node.v === true ? t("always") : null;
    return t("if_when", { c: say(node) });
  } catch {
    return null;
  }
}

/** What the names in a condition stand for, given where the condition is written. null when it is not a condition. */
export function namesAt(path: string[], bp: Blueprint): Names | null {
  const [part, name = "", ...rest] = path;
  const at = (list: Record<string, unknown> | undefined, key: string) => (list && Object.hasOwn(list, key) ? (list[key] as Data) : undefined);
  const last = path.at(-1)!;
  const names = (collection: string | undefined, action?: Action): Names => ([head = "", ...more]) => {
    const fields = collection ? (at(bp.collections, collection)?.fields as Data | undefined) : undefined;
    const def = (from: Data | undefined, key: string | undefined) => (key ? (at(from, key) as Named | undefined) : undefined);
    const alike = (d: Named | undefined) => Object.values((action?.input ?? {}) as Record<string, Named>).some((i) => !!i.label && i.label === d?.label);
    // "Refund" in an action means the amount given. The value already on the record would need another name.
    if (!more.length) return def(fields, head) && !alike(def(fields, head)) ? { def: def(fields, head)!, before: false } : null;
    if (more.length > 1) return null;
    if (head === "input") return def(action?.input as Data | undefined, more[0]) ? { def: def(action!.input as Data, more[0])!, before: false } : null;
    if (head === "before") return def(fields, more[0]) && !alike(def(fields, more[0])) ? { def: def(fields, more[0])!, before: true } : null;
    return null;
  };
  if (part === "actions" && last === "ask" && rest.length === 1) {
    const action = at(bp.actions, name) as Action | undefined;
    return names(action?.on, action);
  }
  if (part === "collections" && ((rest[0] === "ask" && rest.length <= 2) || rest.join() === "erase,when")) return names(name);
  if (part === "roles" && (last === "ask" || last === "where")) {
    if (rest[0] === "can") return names(rest[1]);
    if (rest[0] === "run") {
      const action = at(bp.actions, rest[1] ?? "") as Action | undefined;
      return names(action?.on, action);
    }
  }
  return null;
}
