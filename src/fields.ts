import { type Messages, type Voice, voice } from "./messages.ts";
import { isDate, normalizeDateTime } from "./time.ts";
import { type Data, type Field, isFound } from "./types.ts";

export interface Problem {
  field: string;
  message: string;
}
/** Checks that need more than the value, such as other records and files, come from the caller. */
export interface Lookup {
  zone: string;
  record?: (collection: string, id: string) => boolean;
  member?: (id: string) => boolean;
  file?: (id: string, accept?: string[]) => string | null;
  /** Visitors of a site read these messages in their own language. Programs get English. */
  speak?: Voice;
}

const english = voice("en");
const typeName = (field: Field, { t }: Voice) => t(`type_${field.type}` as keyof Messages);
const length = (text: string) => [...text].length;

/** A form can only send text. A number or a yes written in full means the same, and anything else is refused as before. */
const meant = (field: Field, value: unknown) => {
  if (typeof value !== "string") return value;
  if (field.type === "number" && /^-?\d{1,15}(\.\d{1,10})?$/.test(value)) return Number(value);
  if (field.type === "boolean" && (value === "true" || value === "false")) return value === "true";
  return value;
};

function one(field: Field, given: unknown, look: Lookup, path: string, out: Problem[]): unknown {
  const value = meant(field, given);
  const speak = look.speak ?? english;
  const { t } = speak;
  const bad = (message: string) => {
    out.push({ field: path, message });
    return value;
  };
  const wrong = () => bad(t("mustBe", { type: typeName(field, speak) }));
  switch (field.type) {
    case "text":
    case "markdown": {
      if (typeof value !== "string") return wrong();
      if (value.includes("\0")) return bad(t("badCharacter"));
      const max = field.maxLength ?? (field.type === "text" ? 2000 : 200_000);
      if (length(value) > max) return bad(t("tooLong", { max, n: length(value) }));
      if (field.pattern && value && !new RegExp(`^(?:${field.pattern})$`, "u").test(value))
        return bad(t("badForm"));
      return value;
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return wrong();
      if (field.integer && !Number.isSafeInteger(value)) return bad(t("whole_number"));
      if (field.min !== undefined && value < field.min) return bad(t("atLeast", { n: field.min }));
      if (field.max !== undefined && value > field.max) return bad(t("atMost", { n: field.max }));
      return value;
    case "boolean":
      return typeof value === "boolean" ? value : wrong();
    case "date":
      return typeof value === "string" && isDate(value) ? value : wrong();
    case "datetime": {
      const at = typeof value === "string" ? normalizeDateTime(value, look.zone) : null;
      return at ?? wrong();
    }
    case "select":
      if (typeof value !== "string") return wrong();
      return field.options.includes(value) ? value : bad(t("oneOf", { options: field.options.map((o) => field.labels?.[o] && speak.lang !== "en" ? field.labels[o] : o).join(" / ") }));
    case "ref":
      if (typeof value !== "string") return wrong();
      return !look.record || look.record(field.to, value)
        ? value
        : bad(t("noRecord", { collection: field.to, id: value }));
    case "member":
      if (typeof value !== "string") return wrong();
      return !look.member || look.member(value) ? value : bad(t("noMember", { id: value }));
    case "file": {
      if (typeof value !== "string") return wrong();
      const problem = look.file?.(value, field.accept);
      return problem ? bad(problem) : value;
    }
    case "list": {
      if (!Array.isArray(value)) return wrong();
      if (value.length > 500) return bad(t("atMostItems", { n: 500 }));
      return value.map((item, i) => {
        if (item === null || typeof item !== "object" || Array.isArray(item)) {
          out.push({ field: `${path}[${i}]`, message: t("mustBe", { type: t("type_object") }) });
          return item;
        }
        return record(field.fields, item as Data, look, out, `${path}[${i}].`);
      });
    }
    case "json":
      if (JSON.stringify(value).length > 200_000) return bad(t("tooBig"));
      return value;
    case "formula":
    case "rollup":
      return bad(t("isComputed"));
  }
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);

export function fieldValue(field: Field, value: unknown, look: Lookup, path: string, out: Problem[]): unknown {
  if (value === undefined || value === null) return null;
  const speak = look.speak ?? english;
  const { t } = speak;
  if ("multiple" in field && field.multiple) {
    if (!Array.isArray(value)) {
      out.push({ field: path, message: t("mustBeList", { type: typeName(field, speak) }) });
      return value;
    }
    if (value.length > 200) out.push({ field: path, message: t("atMostItems", { n: 200 }) });
    return [...new Set(value)].map((item, i) => one(field, item, look, `${path}[${i}]`, out));
  }
  return one(field, value, look, path, out);
}

/** Checks the values of one record and returns them in one form. Collects every problem in out instead of stopping at the first. */
export function record(
  fields: Record<string, Field>,
  data: Data,
  look: Lookup,
  out: Problem[],
  prefix = "",
  lookFor = (_name: string): Lookup => look,
): Data {
  const { t } = look.speak ?? english;
  const clean: Data = {};
  for (const [name, value] of Object.entries(data)) {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (!field)
      out.push({
        field: prefix + name,
        message: t("noField", { fields: Object.keys(fields).join(", ") || t("none") }),
      });
    else if (isFound(field)) out.push({ field: prefix + name, message: t("isFound") });
    else clean[name] = fieldValue(field, value, lookFor(name), prefix + name, out);
  }
  for (const [name, field] of Object.entries(fields)) {
    if (field.required && isEmpty(clean[name]) && !out.some((p) => p.field === prefix + name))
      out.push({ field: prefix + name, message: t("required") });
  }
  return clean;
}

/** Turns a value from SQLite back into the field's type. SQLite has neither booleans nor arrays. */
export function fromSql(field: Field | undefined, value: unknown): unknown {
  if (value === null || value === undefined || !field) return value ?? null;
  if (field.type === "boolean" && typeof value === "number") return value !== 0;
  const nested = field.type === "list" || field.type === "json" || ("multiple" in field && field.multiple);
  if (nested && typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/** JSON Schema for the arguments of MCP tools. */
export function jsonSchema(field: Field): Record<string, unknown> {
  const description = [field.label, field.description].filter(Boolean).join(": ");
  const base = description ? { description } : {};
  const item = ((): Record<string, unknown> => {
    switch (field.type) {
      case "text":
      case "markdown":
        return {
          type: "string",
          ...(field.maxLength ? { maxLength: field.maxLength } : {}),
          ...(field.pattern ? { pattern: `^(?:${field.pattern})$` } : {}),
        };
      case "number":
        return {
          type: field.integer ? "integer" : "number",
          ...(field.min !== undefined ? { minimum: field.min } : {}),
          ...(field.max !== undefined ? { maximum: field.max } : {}),
        };
      case "boolean":
        return { type: "boolean" };
      case "date":
        return { type: "string", format: "date" };
      case "datetime":
        return { type: "string", format: "date-time" };
      case "select":
        return { type: "string", enum: field.options };
      case "ref":
        return { type: "string", description: `id of a record in ${field.to}` };
      case "member":
        return { type: "string", description: "id of a member" };
      case "file":
        return { type: "string", description: "id of a file" };
      case "list":
        return { type: "array", items: objectSchema(field.fields) };
      default:
        return {};
    }
  })();
  if ("multiple" in field && field.multiple) return { type: "array", items: item, ...base };
  return { ...item, ...(description && item.description ? { description: `${description} (${item.description})` } : base) };
}

function objectSchema(fields: Record<string, Field>): Record<string, unknown> {
  const required = Object.entries(fields)
    .filter(([, f]) => f.required && f.default === undefined)
    .map(([name]) => name);
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, jsonSchema(f)])),
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}
