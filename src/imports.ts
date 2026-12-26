import type { Importing } from "./batches.ts";
import { distinct, type Need } from "./change.ts";
import { cellText, cellValue, csvLine, type CsvRow, delimiterOf, DELIMITERS, encode, type Encoding, encodingOf, headingsOf, pieces, plain, type Reading, rowsOf, Unread } from "./csv.ts";
import { ObantoError, fail } from "./errors.ts";
import { sha256 } from "./ids.ts";
import { joined, noTwins, type Twins } from "./similar.ts";
import { type Actor, type Collection, type Data, type Field, isComputed, isFound } from "./types.ts";
import type { Workspace } from "./workspace.ts";

/**
 * Brings the rows of a CSV file into a collection, and writes one from it.
 *
 * An AI never carries the rows. It reads the headings, says which goes to which field, and gets back what does not fit.
 * Every row is tried first and taken back, and only when all fit are they written, a few hundred at a time, so that
 * other requests get their turn in between. All of it is one transaction in the journal, and one undo takes it back.
 */
/** Records written, or taken back, at a time. */
export const BATCH = 200;
const ROWS_MAX = 500_000;
const FILE_MAX = 200 * 1024 * 1024;
/** Beyond this many rows that do not fit, the columns are wrong rather than the rows. */
const MISFITS_MAX = 1000;
const PROBLEMS_MAX = 100;
const SAMPLE = 5;
/** Rows in memory at once while a file is written. */
export const EXPORT_PAGE = 2000;

/** Where a column goes: a field, or the record a field refers to, found through one of its fields. */
export interface Target {
  heading: string;
  at: number;
  name: string;
  field: Field | null;
  via?: { collection: string; name: string; field: Field };
}
export interface ImportRow {
  line: number;
  /** Values by field. Empty cells are in blank instead. */
  data: Data;
  blank: string[];
  /** What has to be looked up in other collections, by field. */
  refs: Record<string, unknown[]>;
  problems: Problem[];
  key?: unknown;
}
export interface Problem {
  /** 0 when it is about a record and not about a line. */
  line: number;
  record?: string;
  column?: string;
  value?: string;
  problem: string;
  /** When several rows have the same problem, it is listed once: how many they are, the first lines, and the values that differ. */
  rows?: number;
  lines?: number[];
  values?: string[];
}
export interface Counts {
  created: number;
  updated: number;
  same: number;
  misfits: number;
}
/** What has to be remembered from one batch to the next. Lost with the process, and then found again by reading from the start. */
interface Runner {
  state: string;
  position: number;
  keys: Map<string, number>;
  /** Values of unique fields met so far. Trial batches are taken back, so the database cannot know. */
  seen: Map<string, number>;
  /** Records found through a field such as customer.code. */
  refs: Map<string, string | null>;
  counts: Counts;
  problems: Problem[];
  /** Refused in the trial, where a batch does not see the rows of the ones before it. Only the import itself can tell. */
  unsure: Problem[];
  /** Rows that look like a record that was there. */
  twins: Twins;
  asks: Need[];
  shown: Data[];
  /** What the rows would write, in short. A person approves exactly that. */
  content: string;
}
const fresh = (state: string): Runner => ({ state, position: 0, keys: new Map(), seen: new Map(), refs: new Map(), counts: { created: 0, updated: 0, same: 0, misfits: 0 }, problems: [], unsure: [], twins: noTwins(), asks: [], shown: [], content: "" });
export type Memory = Pick<Runner, "seen" | "refs" | "position">;

// ---- Reading a file ----

interface Opened {
  name: string;
  encoding: Encoding;
  delimiter: string;
  headings: string[];
  /** The rows below the headings. */
  rows: () => AsyncIterable<CsvRow[]>;
}

async function openCsv(workspace: Workspace, actor: Actor, input: Data): Promise<Opened> {
  const info = workspace.shelf.get(actor, String(input.file));
  if (info.size > FILE_MAX) fail("too_large", `A CSV file can have at most ${FILE_MAX / 1024 / 1024} MB`, "Split it into several files.");
  const content = async () => pieces(info.size ? await workspace.shelf.content(info) : new Uint8Array());
  const encoding = (input.encoding as Encoding | undefined) ?? (await encodingOf(await content()));
  const header = Number(input.header ?? 1);
  let delimiter = input.delimiter as string | undefined;
  if (!delimiter) {
    let sample = "";
    const decoder = new TextDecoder(encoding);
    for await (const piece of await content()) {
      sample += decoder.decode(piece, { stream: true });
      if (sample.length > 65_536) break;
    }
    delimiter = delimiterOf(sample, header);
  }
  let headings: string[] | null = null;
  const all = async function* () {
    let begun = false;
    for await (const rows of rowsOf(await content(), encoding, delimiter)) {
      if (begun) {
        yield rows;
        continue;
      }
      const from = rows.findIndex((r) => r.line >= header);
      if (from < 0) continue;
      begun = true;
      const first = rows[from]!;
      headings ??= header === 0 ? first.cells.map((_, i) => `#${i + 1}`) : headingsOf(first.cells);
      yield rows.slice(header === 0 ? from : from + 1);
    }
  };
  for await (const _ of all()) if (headings) break;
  return { name: info.name, encoding, delimiter, headings: headings ?? fail("invalid", header > 1 ? `The file ends before line ${header}` : "The file is empty"), rows: all };
}

/** Adds a problem to the list, or to the one of the same cause. */
function gather(list: Problem[], problem: Problem) {
  const same = list.find((p) => p.problem === problem.problem && p.column === problem.column && p.record === undefined);
  if (!same) return void (list.length < PROBLEMS_MAX && list.push({ ...problem }));
  if ((same.lines ??= [same.line]).length < 10) same.lines.push(problem.line);
  same.rows = (same.rows ?? 1) + 1;
  if (problem.value === undefined || problem.value === same.value) return;
  same.values ??= same.value === undefined ? [] : [same.value];
  if (same.values.length < 10 && !same.values.includes(problem.value)) same.values.push(problem.value);
}

const alike = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s_-]/g, "");

/** The field a heading most likely means, by its name or label. Only what matches exactly, because a guess looks like a decision. */
function suggest(workspace: Workspace, actor: Actor, collection: string, headings: string[], locked = false): Record<string, string> {
  const names = new Map<string, string>();
  const { fields } = workspace.blueprint.collections[collection]!;
  for (const [name, field] of [...Object.entries(fields)].reverse()) {
    if (isComputed(field) || isFound(field) || !!field.locked !== locked) continue;
    const through = field.type === "ref" ? workspace.imports.handle(actor, field.to) : null;
    for (const label of [field.label, name]) if (label) names.set(alike(label), through ? `${name}.${through}` : name);
  }
  if (!locked) names.set("id", "id");
  const used = new Set<string>();
  return Object.fromEntries(headings.flatMap((h) => {
    const name = names.get(alike(h));
    if (!name || used.has(name)) return [];
    used.add(name);
    return [[h, name]];
  }));
}

/** What an AI needs to plan an import, and no more: headings, a few rows, how many there are. */
export async function readCsv(workspace: Workspace, actor: Actor, input: Data): Promise<Data> {
  assertShape(input);
  const { collection } = input as { collection?: string };
  if (collection) workspace.imports.assert(actor, collection);
  const { name, encoding, delimiter, headings, rows } = await openCsv(workspace, actor, input);
  const sample: string[][] = [];
  const values = headings.map(() => new Set<string>());
  let count = 0;
  for await (const part of rows()) {
    count += part.length;
    for (const { cells } of part) {
      if (sample.length < SAMPLE) sample.push(cells.map((c) => (c.length > 80 ? `${c.slice(0, 80)}…` : c)));
      // Columns with few different values are choices, and the AI has to know all of them.
      values.forEach((set, i) => {
        const cell = cells[i] ?? "";
        if (set.size <= 12 && cell) set.add(cell.length > 30 ? "long" : cell).size;
      });
    }
    await breathe();
  }
  const choices = Object.fromEntries(headings.flatMap((h, i) => (values[i]!.size && values[i]!.size <= 12 && count > values[i]!.size * 3 && !values[i]!.has("long") ? [[h, [...values[i]!]]] : [])));
  const columns = collection ? suggest(workspace, actor, collection, headings) : undefined;
  return {
    file: input.file, name, encoding, delimiter, headings, rows: count, sample,
    ...(Object.keys(choices).length ? { choices } : {}),
    ...(columns ? { columns, notMatched: headings.filter((h) => !columns[h]) } : {}),
  };
}

// ---- What goes where ----

const DATES = ["mdy", "dmy"];
const ENCODINGS = ["utf-8", "shift_jis", "utf-16le"];

/** Checks the settings that do not depend on the file. */
export function assertShape(input: Data) {
  const one = (name: string, options: string[]) => {
    if (input[name] !== undefined && !options.includes(String(input[name]))) fail("invalid", `${name} must be one of ${options.map((o) => JSON.stringify(o)).join(", ")}`);
  };
  one("dates", DATES);
  one("decimal", [".", ","]);
  one("encoding", ENCODINGS);
  one("delimiter", DELIMITERS);
  if (input.header !== undefined && Number(input.header) < 0) fail("invalid", "header is the number of a line, or 0 when the file has no headings");
}

function plan(workspace: Workspace, actor: Actor, job: Pick<Importing, "input" | "collection">, headings: string[]): Target[] {
  const { fields } = workspace.blueprint.collections[job.collection]!;
  const columns = (job.input.columns as Record<string, unknown> | undefined) ?? suggest(workspace, actor, job.collection, headings);
  if (!Object.keys(columns).length) fail("invalid", "None of the headings is the name of a field", `Say in columns which goes where. Headings: ${headings.join(", ")}`);
  const targets = Object.entries(columns).map(([heading, to]): Target => {
    const at = headings.indexOf(heading) >= 0 ? headings.indexOf(heading) : /^#\d+$/.test(heading) && Number(heading.slice(1)) <= headings.length ? Number(heading.slice(1)) - 1 : headings.findIndex((h) => alike(h) === alike(heading));
    if (at < 0) fail("invalid", `There is no column "${heading}"`, `The file has: ${headings.join(", ")}`);
    if (typeof to !== "string") return fail("invalid", `columns is { "heading": "field" }, and "${heading}" has no field`);
    const [name = "", through, ...more] = to.split(".");
    if (name === "id" && !through) return { heading, at, name, field: null };
    const field = Object.hasOwn(fields, name) ? fields[name]! : fail("invalid", `There is no field "${name}" in ${job.collection}`, `Fields: ${Object.keys(fields).join(", ")}`);
    if (through === undefined) return { heading, at, name, field };
    if (field.type !== "ref" || more.length) return fail("invalid", `"${to}" cannot be used. Only a reference can be found through one of its fields, such as customer.code`);
    return { heading, at, name, field, via: { collection: field.to, name: through, field: workspace.imports.findable(actor, field.to, through) } };
  });
  const twice = targets.find((t, i) => targets.some((u, j) => j < i && u.name === t.name));
  if (twice) fail("invalid", `Two columns go to ${twice.name}`);
  return targets;
}

/** Turns one line into values. Nothing here asks the database. */
function convert(targets: Target[], row: CsvRow, how: Reading, width: number, key?: string): ImportRow {
  const out: ImportRow = { line: row.line, data: {}, blank: [], refs: {}, problems: [] };
  if (row.cells.length > width) {
    const extra = row.cells.slice(width).some((c) => c.trim());
    if (extra) out.problems.push({ line: row.line, problem: `has ${row.cells.length} cells, but there are ${width} headings. A cell with a comma in it needs quotes` });
  }
  for (const { heading, at, name, field, via } of targets) {
    const cell = row.cells[at] ?? "";
    if (!cell.trim()) {
      if (name !== "id") out.blank.push(name);
      continue;
    }
    try {
      if (via) {
        const many = "multiple" in field! && field.multiple;
        out.refs[name] = (many ? cell.split(/[\n;、；]/).map((c) => c.trim()).filter(Boolean) : [cell]).map((c) => cellValue(via.field, c, how));
      } else {
        const value = field ? cellValue(field, cell, how) : plain(cell);
        if (name === "id") out.key = value;
        else out.data[name] = value;
      }
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      out.problems.push({ line: row.line, column: heading, value: cell.slice(0, 60), problem: e.message });
    }
  }
  if (key && key !== "id") out.key = out.data[key];
  return out;
}

// ---- Running ----

const breathe = () => new Promise<void>((next) => setTimeout(next, 0));
const running = new WeakMap<Workspace, Promise<void>>();
const runners = new WeakMap<Workspace, Map<string, Runner>>();

/** Works on what is unfinished until the time is up. One at a time in a workspace; whoever comes second waits for the first. */
export function runImports(workspace: Workspace, budget = 10_000): Promise<void> {
  const known = running.get(workspace);
  if (known) return known;
  if (!workspace.imports.next()) return Promise.resolve();
  const work = (async () => {
    const until = Date.now() + budget;
    for (let job = workspace.imports.next(); job; job = workspace.imports.next()) {
      try {
        await step(workspace, job, until);
      } catch (e) {
        if (!(e instanceof ObantoError)) console.error(e);
        workspace.imports.troubled(job.id, e);
      }
      if (Date.now() >= until) return;
    }
  })().finally(() => running.delete(workspace));
  running.set(workspace, work);
  return work;
}

/** The work going on, which has to end before the database closes. */
export const underWay = (workspace: Workspace) => running.get(workspace);

/** Waits for an import or an undo that just began, as long as the caller has patience. Anything else goes straight through. */
export async function finished(workspace: Workspace, actor: Actor, result: unknown, seconds: number): Promise<unknown> {
  const { change: id, state } = (result ?? {}) as Data;
  if (typeof id !== "string" || state !== "running") return result;
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const status = workspace.imports.status(actor, id);
    if (status.state !== "running") return status;
    if (Date.now() >= until) return { ...status, message: STILL };
    await Promise.race([runImports(workspace, until - Date.now()), new Promise((next) => setTimeout(next, 500))]);
    await breathe();
  }
}
export const STILL = "Still running. It goes on by itself. Call changes with change: its id and wait: 45 to hear how it ends.";

async function step(workspace: Workspace, job: Importing, until: number) {
  const reach = <T>(run: () => T) => workspace.stacks.reaching(run);
  if (job.phase === "returning") {
    while ((await reach(() => workspace.imports.goBack(job.id))) && Date.now() < until) await breathe();
    return;
  }
  const mine = runners.get(workspace) ?? new Map<string, Runner>();
  runners.set(workspace, mine);
  const phase = `${job.phase}${job.approver ? "+" : ""}`;
  const runner = mine.get(job.id)?.state === phase ? mine.get(job.id)! : fresh(phase);
  mine.set(job.id, runner);
  const actor = workspace.imports.actorOf(job);
  const { input } = job;
  const opened = await openCsv(workspace, actor, input);
  const targets = plan(workspace, actor, job, opened.headings);
  const key = input.key as string | undefined;
  if (job.total === null) {
    let total = 0;
    for await (const rows of opened.rows()) total += rows.length;
    if (!total) fail("invalid", "The file has headings but no rows");
    if (total > ROWS_MAX) fail("too_large", `The file has ${total} rows. One import takes at most ${ROWS_MAX}`, "Split it into several files.");
    // It may fill locked fields, which the batches have to know.
    job = workspace.imports.counted(job.id, actor, targets, {
      ...(input.columns ? {} : { used: Object.fromEntries(targets.map((t) => [t.heading, t.via ? `${t.name}.${t.via.name}` : t.name])) }), total, encoding: opened.encoding, delimiter: opened.delimiter, ignored: opened.headings.filter((_, i) => !targets.some((t) => t.at === i)),
      ...(input.columns ? {} : { locked: suggest(workspace, actor, job.collection, opened.headings, true) }),
    });
  }
  const write = job.phase === "writing";
  const how: Reading = { zone: workspace.blueprint.timezone ?? "UTC", ...(input.dates ? { dates: input.dates as "mdy" } : {}), ...(input.decimal ? { decimal: input.decimal as "," } : {}) };
  const start = write ? job.done : runner.position;
  // Lines before it are only read again for their keys, when another process did them.
  const known = runner.position >= start;
  let position = 0;
  let batch: ImportRow[] = [];
  const flush = async (): Promise<boolean> => {
    if (!batch.length) return true;
    const result = await reach(() => workspace.imports.rows(job, actor, targets, batch, runner, write ? position : null));
    batch = [];
    runner.position = position;
    for (const name of ["created", "updated", "same", "misfits"] as const) runner.counts[name] += result.counts[name];
    result.problems.forEach((p) => gather(runner.problems, p));
    result.unsure.forEach((p) => gather(runner.unsure, p));
    runner.twins = joined(runner.twins, result.twins);
    runner.asks = distinct([...runner.asks, ...result.asks]);
    if (runner.shown.length < SAMPLE) runner.shown.push(...result.shown.slice(0, SAMPLE - runner.shown.length));
    runner.content = sha256(runner.content + result.content);
    if (!write && position % (BATCH * 10) < BATCH) workspace.imports.progress(job.id, position);
    return write ? result.go : runner.counts.misfits < MISFITS_MAX || input.skip === true;
  };
  for await (const rows of opened.rows()) {
    for (const row of rows) {
      position++;
      if (position <= start && known) continue;
      const item = convert(targets, row, how, opened.headings.length, key);
      if (key && item.key !== undefined) {
        const name = JSON.stringify(item.key);
        const before = runner.keys.get(name);
        if (before === undefined) runner.keys.set(name, row.line);
        else item.problems.push({ line: row.line, column: targets.find((t) => t.name === key)!.heading, value: String(item.key).slice(0, 60), problem: `is also on line ${before}` });
      }
      if (position <= start) continue;
      batch.push(item);
      if (batch.length < BATCH) continue;
      if (!(await flush())) return void (write || workspace.imports.tried(job.id, runner, true), mine.delete(job.id));
      await breathe();
      if (Date.now() >= until) return;
    }
  }
  const on = await flush();
  mine.delete(job.id);
  if (!write) workspace.imports.tried(job.id, runner, !on);
  else if (on) workspace.imports.end(job.id);
}

// ---- Writing a file ----

interface Column {
  heading: string;
  name: string;
  field: Field | undefined;
  via?: { name: string; field: Field | undefined };
}

export function exportColumns(workspace: Workspace, actor: Actor, collection: string, wanted: unknown): Column[] {
  const { fields } = workspace.blueprint.collections[collection]!;
  const readable = workspace.readable(actor, collection);
  const given = (wanted as Record<string, unknown> | undefined) ?? everything(workspace, actor, fields, readable);
  const columns = Object.entries(given).map(([heading, to]): Column => {
    if (typeof to !== "string") return fail("invalid", `columns is { "heading": "field" }, and "${heading}" has no field`);
    const [name = "", through, ...more] = to.split(".");
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (!readable.has(name)) return fail("invalid", `There is no field "${name}" in ${collection}`, `You can use: ${[...readable].join(", ")}`);
    if (through === undefined) return { heading, name, field };
    if (field?.type !== "ref" || more.length || !workspace.readable(actor, field.to).has(through)) return fail("invalid", `"${to}" cannot be used`, "A reference goes one step, such as customer.name.");
    const inner = workspace.blueprint.collections[field.to]!.fields;
    return { heading, name, field, via: { name: through, field: Object.hasOwn(inner, through) ? inner[through] : undefined } };
  });
  return columns.length ? columns : fail("invalid", "columns is empty");
}

/** Every field they may read, with its label as the heading, and the id first so that the file can come back in. */
function everything(workspace: Workspace, actor: Actor, fields: Collection["fields"], readable: Set<string>): Record<string, string> {
  const out: Record<string, string> = { id: "id" };
  for (const [name, field] of Object.entries(fields)) {
    if (!readable.has(name)) continue;
    const through = field.type === "ref" ? workspace.imports.handle(actor, field.to) : null;
    out[field.label && !(field.label in out) ? field.label : name] = through ? `${name}.${through}` : name;
  }
  return out;
}

/** Whether all that a file would hold may be read, before the first of it is sent. */
export async function assertExport(workspace: Workspace, actor: Actor, query: Data) {
  const expand = refsOf(exportColumns(workspace, actor, String(query.collection), query.columns));
  await workspace.reads.before(actor, async function* (collect) {
    for (let cursor: string | null | undefined; cursor !== null; ) {
      cursor = (await workspace.stacks.reaching(() => collect(() => workspace.exportPage(actor, { ...query, ...(cursor ? { cursor } : {}), ...(expand.length ? { expand } : {}) })))).next;
      yield;
    }
  });
}
/** The references whose records a file takes columns from. */
const refsOf = (columns: ReturnType<typeof exportColumns>) => [...new Set(columns.filter((c) => c.via).map((c) => c.name))];

/** A file made while it is sent, a page at a time, so its size does not matter. */
export function csvStream(workspace: Workspace, actor: Actor, query: Data): ReadableStream<Uint8Array> {
  const columns = exportColumns(workspace, actor, String(query.collection), query.columns);
  const encoding = (query.encoding as Encoding | undefined) ?? "utf-8";
  const zone = workspace.blueprint.timezone ?? "UTC";
  const refs = refsOf(columns);
  let cursor: string | null | undefined;
  return new ReadableStream({
    async pull(controller) {
      try {
        // Excel takes a file without this mark for the encoding of the country.
        let text = cursor === undefined ? `${encoding === "utf-8" ? "\ufeff" : ""}${csvLine(columns.map((c) => c.heading))}` : "";
        const { records, next } = await workspace.stacks.reaching(() => workspace.exportPage(actor, { ...query, ...(cursor ? { cursor } : {}), ...(refs.length ? { expand: refs } : {}) }));
        for (const record of records)
          text += csvLine(columns.map(({ name, field, via }) => {
            const value = record[name];
            // Another column may have brought the whole record in.
            if (!via) return cellText(field, refs.includes(name) ? (Array.isArray(value) ? value.map((r) => (r as Data).id) : (value as Data | null)?.id) : value, zone);
            const own = (r: unknown) => cellText(via.field, (r as Data | null)?.[via.name], zone);
            return Array.isArray(value) ? value.map(own).join("; ") : own(value);
          }));
        controller.enqueue(encode(text, encoding));
        cursor = next;
        if (next === null) controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });
}
