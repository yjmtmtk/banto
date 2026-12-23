import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fail } from "./errors.ts";
import type { Data } from "./types.ts";

interface OldField {
  name: string; type: string; label?: string; description?: string; required?: boolean; default?: unknown; unique?: boolean;
  maxLength?: number; pattern?: string; min?: number; max?: number; integer?: boolean; options?: string[]; multiple?: boolean;
  accept?: string[]; collection?: string; fields?: OldField[]; balance?: { by: string; min?: number; max?: number };
}
interface OldCollection { name: string; label?: string; description?: string; public?: boolean; href?: string; fields: OldField[] }
interface OldEntry { id: string; collection: string; slug: string | null; status: string; data: Data; createdAt: string; publishedAt: string | null; unpublishAt?: string | null }
interface OldMedia { id: string; filename?: string; mimeType: string; private?: string | false }
export interface OldSite { format: string; version: number; collections: OldCollection[]; entries: OldEntry[]; media: OldMedia[]; users?: { name: string }[] }

export interface Ways {
  api: (op: string, input: Data) => Promise<Data>;
  /** Sends a file and returns its id. */
  send: (path: string, name: string, type: string) => Promise<string>;
  say: (text: string) => void;
}

const LIVE = "state == 'published' and publishedAt <= now() and (unpublishAt == null or unpublishAt > now())";
const TAKEN = new Set(["id", "version", "createdAt", "createdBy", "updatedAt", "updatedBy", "slug", "state", "publishedAt", "unpublishAt", "addedAt"]);
const fieldName = (name: string) => (TAKEN.has(name) ? `${name}_` : name);
const collectionName = (name: string) => name.replace(/-/g, "_");

function field(old: OldField, notes: string[], at: string): Data {
  const keep = (...keys: (keyof OldField)[]) => Object.fromEntries(keys.filter((k) => old[k] !== undefined && old[k] !== null).map((k) => [k, old[k]]));
  const base = keep("label", "description", "required", "unique", ...(["image", "file", "reference"].includes(old.type) ? [] : ["default" as const]));
  switch (old.type) {
    case "text": case "textarea": return { type: "text", ...base, ...keep("maxLength", "pattern") };
    case "markdown": return { type: "markdown", ...base, ...keep("maxLength", "pattern") };
    case "number": return { type: "number", ...base, ...keep("min", "max", "integer") };
    case "boolean": case "datetime": case "json": return { type: old.type, ...base };
    case "select": return { type: "select", ...base, ...keep("options", "multiple") };
    case "image": return { type: "file", accept: ["image/*"], ...base, ...keep("multiple") };
    case "file": return { type: "file", ...base, ...keep("accept", "multiple") };
    case "reference": return { type: "ref", to: collectionName(old.collection!), ...base, ...keep("multiple") };
    case "list": return { type: "list", ...base, fields: Object.fromEntries((old.fields ?? []).map((f) => [f.name, field(f, notes, `${at}.${f.name}`)])) };
    default:
      notes.push(`${at}: "${old.type}" is not known here, so it became json`);
      return { type: "json", ...base };
  }
}

/** The blueprint that does what the collections of a femtocms site did. */
export function translate(site: OldSite): { patch: Data; notes: string[] } {
  const notes: string[] = [];
  const collections: Record<string, Data & { fields: Data }> = {};
  const open: Data = {};
  for (const c of site.collections) {
    const name = collectionName(c.name);
    const fields = Object.fromEntries(c.fields.map((f) => [fieldName(f.name), field(f, notes, `${name}.${f.name}`)]));
    for (const f of c.fields) if (f.name !== fieldName(f.name)) notes.push(`${name}.${f.name} is now ${fieldName(f.name)}, because the name is taken`);
    collections[name] = {
      ...(c.label ? { label: c.label } : {}), ...(c.description ? { description: c.description } : {}), sort: c.public ? "-publishedAt" : "-addedAt",
      fields: {
        ...fields,
        slug: { type: "text", unique: true, description: "The name in the address" },
        state: { type: "select", options: ["draft", "published"], default: "draft" },
        publishedAt: { type: "datetime" },
        unpublishAt: { type: "datetime" },
        addedAt: { type: "datetime", default: "=now()", description: "When it was first written, also before the move to Banto" },
      },
    };
    if (c.public) open[name] = { read: { where: LIVE } };
    if (c.href) notes.push(`${name} had its pages at ${c.href}. To serve pages here, add the plugin site`);
  }
  // A ledger kept a sum within limits. Here the record it is about sums it up, and a rule keeps it.
  for (const c of site.collections)
    for (const f of c.fields) {
      if (!f.balance) continue;
      const by = c.fields.find((x) => x.name === f.balance!.by);
      const parent = by?.type === "reference" && !by.multiple ? collections[collectionName(by.collection!)] : undefined;
      if (!parent) {
        notes.push(`${c.name}.${f.name}: the limit on its sum per ${f.balance.by} did not move. Make ${f.balance.by} a ref to a collection with a rollup and a rule`);
        continue;
      }
      const total = `${collectionName(c.name)}_${f.name}`;
      parent.fields[total] = { type: "rollup", from: collectionName(c.name), via: fieldName(by!.name), op: "sum", field: fieldName(f.name) };
      const { min, max } = f.balance;
      const check = [...(min === undefined ? [] : [`${total} >= ${min}`]), ...(max === undefined ? [] : [`${total} <= ${max}`])].join(" and ");
      if (check) parent.rules = [...((parent.rules as Data[] | undefined) ?? []), { check, message: `${f.label ?? f.name}: the sum must stay ${[min === undefined ? "" : `at ${min} or more`, max === undefined ? "" : `at ${max} or less`].filter(Boolean).join(" and ")}` }];
    }
  return { patch: { collections, ...(Object.keys(open).length ? { roles: { public: { can: open } } } : {}) }, notes };
}

/** References are filled in once everything they could point to is there. */
export async function moveFemtocms(folder: string, { api, send, say }: Ways): Promise<Data> {
  const site = JSON.parse(readFileSync(join(folder, "data.json"), "utf8")) as OldSite;
  if (site.format !== "femtocms-export" || site.version !== 1) fail("invalid", "This is not a folder made by femtocms export");
  const { patch, notes } = translate(site);
  const { blueprint } = (await api("blueprint", {})) as { blueprint: { collections: Data } };
  const clash = Object.keys(patch.collections as Data).filter((name) => blueprint.collections[name]);
  if (clash.length) fail("refused", `This workspace already has ${clash.join(", ")}`, "Move into a new workspace, or rename these first.");
  // Everything is checked by the workspace, so a mistake in the shape shows before any file is sent.
  await api("plan", { patch });

  const local = readdirSync(join(folder, "media"), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
  const files = new Map<string, string>();
  for (const m of site.media) {
    const name = local.find((f) => f.startsWith(`${m.id}-`));
    if (!name) fail("invalid", `The content of ${m.filename ?? m.id} is missing in ${join(folder, "media")}`);
    files.set(m.id, await send(join(folder, "media", name!), m.filename ?? `file${extname(name!)}`, m.mimeType));
  }
  if (files.size) say(`${files.size} files`);

  await api("apply", { patch, reason: "Moved from femtocms" });
  const all = new Map(site.collections.map((c) => [c.name, c]));
  const ids = new Map<string, string>();
  const url = /(?:https?:\/\/[^\s/"'()<>]+)?\/media\/(m_[0-9a-z]{12})(?:\/[^\s"'()<>?#]*)?(?:\?[^\s"'()<>#]*)?/g;
  const later: { collection: string; id: string; data: Data }[] = [];
  const used = new Set<string>();
  const file = (id: string) => {
    if (files.has(id)) used.add(id);
    return files.get(id) ?? null;
  };
  const value = (f: OldField, v: unknown, missing: () => void): unknown => {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v) && f.type !== "json") return f.type === "list" ? (v as Data[]).map((row) => values(f.fields ?? [], row, missing, (n) => n)) : v.map((x) => value(f, x, missing)).filter((x) => x !== null);
    if (f.type === "image" || f.type === "file") return file(String(v));
    if (f.type === "reference") return ids.get(String(v)) ?? (missing(), null);
    if (f.type === "markdown" || f.type === "text" || f.type === "textarea") return String(v).replace(url, (whole, id: string) => (file(id) ? `/files/${file(id)}` : whole));
    return v;
  };
  const values = (fields: OldField[], data: Data, missing: () => void, rename = fieldName): Data =>
    Object.fromEntries(fields.filter((f) => data[f.name] !== undefined).map((f) => [rename(f.name), value(f, data[f.name], missing)]));

  // Collections that others refer to go first.
  const order: string[] = [];
  const visit = (name: string, path: string[]) => {
    if (order.includes(name) || path.includes(name) || !all.has(name)) return;
    const refs = (fields: OldField[]): OldField[] => fields.flatMap((f) => (f.type === "list" ? refs(f.fields ?? []) : f.type === "reference" ? [f] : []));
    for (const f of refs(all.get(name)!.fields)) visit(f.collection!, [...path, name]);
    order.push(name);
  };
  for (const name of all.keys()) visit(name, []);
  const known = new Set(site.entries.map((e) => e.id));
  for (const name of order) {
    const entries = site.entries.filter((e) => e.collection === name).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const { fields } = all.get(name)!;
    const collection = collectionName(name);
    for (let i = 0; i < entries.length; i += 200) {
      const part = entries.slice(i, i + 200);
      const open: number[] = [];
      const records = part.map((e, n) => ({
        ...values(fields, e.data, () => open.push(n)), slug: e.slug, state: e.status === "published" ? "published" : "draft",
        publishedAt: e.publishedAt, unpublishAt: e.unpublishAt ?? null, addedAt: e.createdAt,
      }));
      const made = (await api("create", { collection, records, reason: "Moved from femtocms", requestId: `femtocms-${name}-${i}` })) as { ids: string[] };
      made.ids.forEach((id, n) => ids.set(part[n]!.id, id));
      for (const n of new Set(open)) later.push({ collection, id: made.ids[n]!, data: part[n]!.data });
    }
    if (entries.length) say(`${entries.length} in ${collection}`);
  }
  for (const collection of new Set(later.map((l) => l.collection))) {
    const rows = later.filter((l) => l.collection === collection);
    const { fields } = site.collections.find((c) => collectionName(c.name) === collection)!;
    const refs = fields.filter((f) => f.type === "reference" || f.type === "list");
    for (let i = 0; i < rows.length; i += 200)
      await api("update", { collection, reason: "Moved from femtocms", records: rows.slice(i, i + 200).map(({ id, data }) => ({ id, data: values(refs, data, () => {}) })) });
  }
  if (site.users && site.users.length > 1) notes.push(`People and keys did not move: ${site.users.map((u) => u.name).join(", ")}. Make their roles in the blueprint, then invite them`);
  if (used.size < files.size) notes.push(`${files.size - used.size} files are used by no entry. They go by themselves after 7 days unless a record uses them`);
  notes.push("Earlier versions and the trash are not part of a femtocms export");
  return { collections: site.collections.length, records: known.size, files: files.size, notes };
}
