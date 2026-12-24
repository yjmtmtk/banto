import { existsSync, readFileSync } from "node:fs";
import { fail } from "./errors.ts";
import { STANDARD } from "./ops.ts";
import type { Field } from "./types.ts";

/** The words of a command line, taken apart. */
export interface Parsed {
  words: string[];
  flags: Record<string, string | true>;
  pairs: [string, string | { json: unknown }][];
}

/** Flags without a value, besides those of an operation that are only true or false. Any other --name takes the next word. */
const SWITCHES = new Set(["owner", "preview", "help", "guide", "html", "disabled", "approve", "trust-proxy", "force", "temporary", "look", "yes", "back", "here", "skip", "clear", "hooks", "leave-changed", "leaveChanged", "unused", "largest"]);

function isSwitch(name: string, command: string): boolean {
  const type = STANDARD.find((o) => o.name === command.replace(/-/g, "_"))?.input[name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())]?.type;
  return type === "boolean" || (type !== "string" && SWITCHES.has(name));
}

export function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { words: [], flags: {}, pairs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const long = /^--([a-zA-Z][\w-]*)(?::?=([\s\S]*))?$/.exec(arg);
    if (long || arg === "-m" || arg === "-h") {
      const name = arg === "-m" ? "reason" : arg === "-h" ? "help" : long![1]!;
      if (long?.[2] !== undefined) out.flags[name] = long[2];
      // changes takes a number of seconds here, login takes nothing.
      // For save_shortcut, html is what it shows.
      else if (isSwitch(name, out.words[0] ?? "") || (name === "wait" && !/^\d+$/.test(argv[i + 1] ?? ""))) {
        // --hooks true is how some write it. false is as if it were not there.
        const said = /^(true|false)$/.test(argv[i + 1] ?? "") ? argv[++i] : "true";
        if (said === "true") out.flags[name] = true;
      }
      else if (argv[i + 1] === undefined) fail("invalid", `${arg} needs a value`);
      else out.flags[name] = argv[++i]!;
      continue;
    }
    const pair = /^([A-Za-z_]\w*)(:?=)([\s\S]*)$/.exec(arg);
    if (pair) out.pairs.push([pair[1]!, pair[2] === ":=" ? { json: parseJson(pair[3]!, pair[1]!) } : content(pair[3]!)]);
    else out.words.push(arg);
  }
  return out;
}

/** Splits at commas, but not inside brackets or quotes: year(add(day, -3, 'months')) is one. */
export function split(value: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const [token] of value.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[\s\S]/g)) {
    if (/^[([{]$/.test(token)) depth++;
    else if (/^[)\]}]$/.test(token)) depth--;
    if (token === "," && depth <= 0) parts.push("");
    else parts[parts.length - 1] += token;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

export const content = (value: string) => (value.startsWith("@") && existsSync(value.slice(1)) ? readFileSync(value.slice(1), "utf8") : value);
export function parseJson(value: string, name: string): unknown {
  try {
    return JSON.parse(content(value));
  } catch {
    if (/^@./.test(value) && !existsSync(value.slice(1))) return fail("not_found", `There is no file ${value.slice(1)}`);
    return fail("invalid", `${name} must be JSON`);
  }
}

/** Turns a word into a value of the field's type. A shell only knows text. */
export function coerce(field: Field | undefined, value: string): unknown {
  if (!field) return value;
  if (value === "") return null;
  if ("multiple" in field && field.multiple) return value.startsWith("[") ? parseJson(value, "The value") : value.split(",").map((v) => v.trim());
  switch (field.type) {
    case "number":
      return Number.isNaN(Number(value)) ? value : Number(value);
    case "boolean":
      return value === "true" ? true : value === "false" ? false : value;
    case "list":
    case "json":
      return parseJson(value, "The value");
    default:
      return value;
  }
}

/** What was written after a flag, if anything was. */
export const said = (flags: Parsed["flags"], name: string) => (typeof flags[name] === "string" ? flags[name] : undefined);
