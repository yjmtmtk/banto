import type { Data } from "./types.ts";

/** JSON that does not depend on the order of keys. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** Whether two values say the same. Nothing and null do, and the order of keys does not matter. */
export const alike = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The list some text is, or the text itself when it only looks like one. */
export function listIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A patch as in RFC 7396. null removes the place it is written. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const base: Data =
    target !== null && typeof target === "object" && !Array.isArray(target) ? { ...(target as Data) } : {};
  for (const [key, value] of Object.entries(patch as Data)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    if (value === null) delete base[key];
    else base[key] = mergePatch(base[key], value);
  }
  return base;
}
