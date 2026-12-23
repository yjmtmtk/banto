import { isDate, normalizeDateTime } from "./time.ts";
import type { Data, Field } from "./types.ts";

export interface Problem {
  field: string;
  message: string;
}
/** 他の行やファイルなど、値だけでは決まらない検査は、呼び出し側が渡す。 */
export interface Lookup {
  zone: string;
  record?: (collection: string, id: string) => boolean;
  member?: (id: string) => boolean;
  file?: (id: string, accept?: string[]) => string | null;
}

const TYPE_NAMES: Record<Field["type"], string> = {
  text: "文字列",
  markdown: "文字列（Markdown）",
  number: "数値",
  boolean: "true か false",
  date: "YYYY-MM-DD の日付",
  datetime: "ISO 8601 の日時",
  select: "選択肢の文字列",
  ref: "レコードの id",
  member: "メンバーの id",
  file: "ファイルの id",
  list: "オブジェクトの配列",
  json: "JSON",
  formula: "計算項目",
  rollup: "計算項目",
};

const length = (text: string) => [...text].length;

function one(field: Field, value: unknown, look: Lookup, path: string, out: Problem[]): unknown {
  const bad = (message: string) => {
    out.push({ field: path, message });
    return value;
  };
  const wrong = () => bad(`${TYPE_NAMES[field.type]}が必要です`);
  switch (field.type) {
    case "text":
    case "markdown": {
      if (typeof value !== "string") return wrong();
      if (value.includes("\0")) return bad("使えない文字が含まれています");
      const max = field.maxLength ?? (field.type === "text" ? 2000 : 200_000);
      if (length(value) > max) return bad(`${max} 文字までです（${length(value)} 文字）`);
      if (field.pattern && value && !new RegExp(`^(?:${field.pattern})$`, "u").test(value))
        return bad(`決められた形（${field.pattern}）に合いません`);
      return value;
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return wrong();
      if (field.integer && !Number.isSafeInteger(value)) return bad("整数が必要です");
      if (field.min !== undefined && value < field.min) return bad(`${field.min} 以上が必要です`);
      if (field.max !== undefined && value > field.max) return bad(`${field.max} 以下が必要です`);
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
      return field.options.includes(value) ? value : bad(`選べるのは ${field.options.join(" / ")} です`);
    case "ref":
      if (typeof value !== "string") return wrong();
      return !look.record || look.record(field.to, value)
        ? value
        : bad(`${field.to} に「${value}」は見つかりません`);
    case "member":
      if (typeof value !== "string") return wrong();
      return !look.member || look.member(value) ? value : bad(`メンバー「${value}」は見つかりません`);
    case "file": {
      if (typeof value !== "string") return wrong();
      const problem = look.file?.(value, field.accept);
      return problem ? bad(problem) : value;
    }
    case "list": {
      if (!Array.isArray(value)) return wrong();
      if (value.length > 500) return bad("500 件までです");
      return value.map((item, i) => {
        if (item === null || typeof item !== "object" || Array.isArray(item)) {
          out.push({ field: `${path}[${i}]`, message: "オブジェクトが必要です" });
          return item;
        }
        return record(field.fields, item as Data, look, out, `${path}[${i}].`);
      });
    }
    case "json":
      if (JSON.stringify(value).length > 200_000) return bad("大きすぎます");
      return value;
    case "formula":
    case "rollup":
      return bad("計算項目には書き込めません");
  }
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);

export function fieldValue(field: Field, value: unknown, look: Lookup, path: string, out: Problem[]): unknown {
  if (value === undefined || value === null) return null;
  if ("multiple" in field && field.multiple) {
    if (!Array.isArray(value)) {
      out.push({ field: path, message: `${TYPE_NAMES[field.type]}の配列が必要です` });
      return value;
    }
    if (value.length > 200) out.push({ field: path, message: "200 件までです" });
    return [...new Set(value)].map((item, i) => one(field, item, look, `${path}[${i}]`, out));
  }
  return one(field, value, look, path, out);
}

/** 1 件分の値を検査し、そろえた値を返す。問題は最初の 1 つで止めず、すべて out に集める。 */
export function record(
  fields: Record<string, Field>,
  data: Data,
  look: Lookup,
  out: Problem[],
  prefix = "",
): Data {
  const clean: Data = {};
  for (const [name, value] of Object.entries(data)) {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (!field)
      out.push({
        field: prefix + name,
        message: `この項目はありません（ある項目: ${Object.keys(fields).join(", ") || "なし"}）`,
      });
    else clean[name] = fieldValue(field, value, look, prefix + name, out);
  }
  for (const [name, field] of Object.entries(fields)) {
    if (field.required && isEmpty(clean[name]) && !out.some((p) => p.field === prefix + name))
      out.push({ field: prefix + name, message: "必須です" });
  }
  return clean;
}

/** SQLite から返る値を、項目の型に戻す。SQLite には真偽値も配列もない。 */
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

/** MCP の道具の引数や describe に使う JSON Schema。 */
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
        return { type: "string", description: `${field.to} の id` };
      case "member":
        return { type: "string", description: "メンバーの id" };
      case "file":
        return { type: "string", description: "ファイルの id" };
      case "list":
        return { type: "array", items: objectSchema(field.fields) };
      default:
        return {};
    }
  })();
  if ("multiple" in field && field.multiple) return { type: "array", items: item, ...base };
  return { ...item, ...(description && item.description ? { description: `${description}（${item.description}）` } : base) };
}

export function objectSchema(fields: Record<string, Field>): Record<string, unknown> {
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
