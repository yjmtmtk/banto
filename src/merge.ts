import { alike } from "./json.ts";

/**
 * Two blueprints that began as the same one, put together: what the trial changed since goes into what the real one has become. Where both changed the same
 * thing in different ways, nobody but a person or an AI can say what is meant, so it is named and nothing is guessed.
 */
export interface Clash {
  path: string;
  before: unknown;
  real: unknown;
  trial: unknown;
}

/** Lists in which each entry stands for itself, whatever stands beside it. What both added is there afterwards. In any other list, such as steps, the order is the meaning. */
const SETS = new Set(["fields", "rules", "unique", "noOverlap", "index", "except", "with", "require", "options", "on", "roles"]);

const same = (a: unknown, b: unknown) => (a === undefined || b === undefined ? a === b : alike(a, b));
const named = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown) => value === undefined || Array.isArray(value);

export function merge(before: unknown, real: unknown, trial: unknown, clashes: Clash[], path = ""): unknown {
  if (same(trial, before) || same(trial, real)) return real;
  if (same(real, before)) return trial;
  if (named(real) && named(trial) && (before === undefined || named(before))) {
    const was = before ?? {};
    return Object.fromEntries([...new Set([...Object.keys(real), ...Object.keys(trial)])].flatMap((key) => {
      const value = merge(own(was, key), own(real, key), own(trial, key), clashes, path ? `${path}.${key}` : key);
      return value === undefined ? [] : [[key, value]];
    }));
  }
  if (SETS.has(path.split(".").at(-1)!) && list(before) && Array.isArray(real) && Array.isArray(trial)) {
    const was = (before ?? []) as unknown[];
    const has = (all: unknown[], one: unknown) => all.some((other) => alike(other, one));
    const added = trial.filter((one) => !has(was, one) && !has(real, one));
    // One that both took out, while both put something in, was most likely written anew by both.
    const both = was.some((one) => !has(real, one) && !has(trial, one)) && added.length > 0 && real.some((one) => !has(was, one) && !has(trial, one));
    if (!both) return [...real.filter((one) => !has(was, one) || has(trial, one)), ...added];
  }
  clashes.push({ path, before: before ?? null, real: real ?? null, trial: trial ?? null });
  return real;
}
const own = (value: Record<string, unknown>, key: string) => (Object.hasOwn(value, key) ? value[key] : undefined);

/** A field that got another name, in the order it happened. */
export interface Rename {
  collection: string;
  from: string;
  to: string;
}
/** Where fields of the beginning ended up, as rename of apply writes it. One that did not exist then is left out. */
export function moves(renames: Rename[], existed: (collection: string, field: string) => boolean): Record<string, string> {
  const now = new Map<string, string>();
  for (const { collection, from, to } of renames) {
    const first = [...now].find(([key, name]) => key.startsWith(`${collection}.`) && name === from)?.[0] ?? (existed(collection, from) && !now.has(`${collection}.${from}`) ? `${collection}.${from}` : null);
    if (first) now.set(first, to);
  }
  return Object.fromEntries([...now].filter(([key, name]) => key.split(".")[1] !== name));
}
