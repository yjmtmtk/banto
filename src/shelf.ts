import { sender, SYSTEM_ACTOR, voiceOf } from "./actors.ts";
import { keepMs } from "./blueprint.ts";
import { fail, failTo } from "./errors.ts";
import { table } from "./expr.ts";
import { same } from "./ids.ts";
import { voice } from "./messages.ts";
import { fileSize } from "./rights.ts";
import { type Db, PAGE_MAX, recall, remember, type SqlRow } from "./sql.ts";
import { type Blobs, type Content, OWN } from "./store.ts";
import { DAY } from "./time.ts";
import type { Actor, Blueprint, Data, Role } from "./types.ts";

const UNUSED_FILE_MS = 7 * DAY;
/** Visitors send small files unless the role says otherwise, and what no record uses may not pile up. */
const PUBLIC_FILE = 20 * 1024 * 1024;
const PUBLIC_UNUSED = 1024 ** 3;
const UPLOAD_MS = 6 * DAY;
export const showSize = (bytes: number) => {
  const step = Math.min(4, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  return `${Math.round((bytes / 1024 ** step) * 10) / 10} ${["B", "KB", "MB", "GB", "TB"][step]}`;
};
interface Use {
  field: string;
  file: string;
  kind: "field" | "text" | "mention";
}
export const mentions = (value: unknown): string[] => {
  const text = typeof value === "string" ? value : value && typeof value === "object" ? JSON.stringify(value) : "";
  return text.includes("file_") ? [...new Set(text.match(/\bfile_\w+/g) ?? [])] : [];
};

/** What this needs of the workspace. */
export interface Keeper {
  readonly db: Db;
  readonly blueprint: Blueprint;
  time(): Date;
  member(id: string): Actor | null;
  role(actor: Actor): Role | null;
  runsWorkspace(actor: Actor): boolean;
  readable(actor: Actor, collection: string): Set<string>;
  visible(actor: Actor, collection: string, id: string): Data | null;
  /** Whether they may see these prepared changes. */
  sharesPrepared(actor: Actor, id: string): boolean;
  /** Whether a plugin shows the file to everyone, such as a picture on a page of the site. */
  shows(file: string, type: string): boolean;
  countWrite(actor: Actor, op?: string, count?: number): void;
  sign(text: string): string;
}

/** The files on record: who may send and open them, what uses them, how long they stay and in which store they are. Their contents pass by in files.ts. */
export class Shelf {
  private readonly home: Keeper;
  constructor(home: Keeper) {
    this.home = home;
  }
  private get db() {
    return this.home.db;
  }

  /** The files a record uses. A field of type file and /files/<id> in Markdown also show the file to whoever may read the field; any other mention only keeps it. */
  usedIn(collection: string, data: Data): Use[] {
    const fields = this.home.blueprint.collections[collection]?.fields ?? {};
    return Object.entries(data).flatMap(([field, value]): Use[] => {
      const type = fields[field]?.type;
      if (type === "file") return ([value ?? []].flat() as unknown[]).map((file) => ({ field, file: String(file), kind: "field" }));
      const shown = type === "markdown" && typeof value === "string" ? [...value.matchAll(/\/files\/(file_\w+)/g)].map((m) => m[1]!) : [];
      return [...shown.map((file): Use => ({ field, file, kind: "text" })), ...mentions(value).filter((f) => !shown.includes(f)).map((file): Use => ({ field: `~${field}`, file, kind: "mention" }))];
    });
  }

  /** Records what uses which file. A file nothing uses starts its way out at that moment; using it again calls it back. */
  use(collection: string, record: string, uses: Use[], at: string, writers: { by: Actor[]; again: boolean } | null) {
    const old = this.db.all("DELETE FROM links WHERE collection = ? AND record = ? RETURNING field, file", collection, record);
    const linked = new Set(old.map((l) => `${l.field}/${l.file}`));
    for (const { field, file, kind } of uses) {
      // Writing an id into a text must not publish a file the writer cannot see. It counts as a mention, and stays one when
      // somebody else changes the record or brings the text back, until someone who may open the file writes it in anew.
      const mark = [file, `~${collection}`, `${record}/${field}`] as const;
      const hidden = kind === "text" && writers !== null && !linked.has(`${field}/${file}`) && (linked.has(`~${field}/${file}`)
        || (writers.again && this.db.all("SELECT 1 FROM file_uses WHERE file = ? AND collection = ? AND record = ?", ...mark).length > 0)
        || !this.db.all("SELECT 1 FROM files WHERE id = ?", file).length || !writers.by.every((actor) => this.canOpen(actor, file)));
      if (hidden) this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", ...mark);
      else if (kind === "text" && writers) this.db.all("DELETE FROM file_uses WHERE file = ? AND collection = ? AND record = ?", ...mark);
      this.db.all("INSERT OR IGNORE INTO links(collection,record,field,file) VALUES(?,?,?,?)", collection, record, hidden ? `~${field}` : field, file);
      // Also what earlier versions used, so that nothing ever has to search the journal for it.
      this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", file, collection, record);
    }
    for (const file of new Set([...uses.map((u) => u.file), ...old.map((l) => String(l.file))])) this.weigh(file, at);
  }

  /** Decides until when a file stays. */
  weigh(id: string, at: string) {
    const row = this.db.all("SELECT used, free_at FROM files WHERE id = ? AND gone = 0", id)[0];
    if (!row) return;
    if (this.db.all("SELECT 1 FROM links WHERE file = ? LIMIT 1", id).length) {
      this.db.all("UPDATE files SET used = 1, free_at = NULL, due_at = NULL WHERE id = ?", id);
      return;
    }
    const free = String(row.free_at ?? at);
    // With several collections, the one that keeps files longest decides.
    const { keepFiles, collections } = this.home.blueprint;
    const users = this.db.all("SELECT DISTINCT collection FROM file_uses WHERE file = ? AND collection != '' AND collection NOT LIKE '~%'", id).map((r) => keepMs(collections[String(r.collection)]?.keepFiles ?? keepFiles));
    const keep = !row.used ? UNUSED_FILE_MS : users.length ? Math.max(...users) : keepMs(keepFiles);
    this.db.all("UPDATE files SET free_at = ?, due_at = ? WHERE id = ?", free, keep === Infinity ? null : new Date(Date.parse(free) + keep).toISOString(), id);
  }

  /** Decides again for all that nothing uses, after the times for it changed. */
  weighFree(at: string) {
    for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0 AND free_at IS NOT NULL")) this.weigh(String(id), at);
  }

  /** Files that only a prepared change uses must stay as well. Those who share the changes may open the ones in open. */
  usePrepared(id: string, changes: unknown, open: (file: string) => boolean, at: string) {
    this.use("", id, mentions(changes).map((file) => ({ field: open(file) ? "changes" : "~changes", file, kind: "mention" })), at, null);
  }

  useBlueprint(at: string) {
    this.use("", "blueprint", mentions(this.home.blueprint).map((file) => ({ field: "~", file, kind: "mention" })), at, null);
  }

  /** For a workspace from before links covered what they do now. */
  relink(at: string) {
    if (!this.db.all("SELECT 1 FROM files LIMIT 1").length) return;
    // Files that nothing uses start their time now, not in the past.
    for (const collection of Object.keys(this.home.blueprint.collections))
      for (const row of this.db.all(`SELECT id, data FROM ${table(collection)} WHERE deleted_at IS NULL AND instr(data, 'file_') > 0`)) {
        const id = String(row.id);
        for (const { field, file, kind } of this.usedIn(collection, JSON.parse(String(row.data)) as Data))
          if (kind === "mention" || !this.db.all("SELECT 1 FROM links WHERE collection = ? AND record = ? AND field = ? AND file = ?", collection, id, field, file).length)
            this.db.all("INSERT OR IGNORE INTO links(collection,record,field,file) VALUES(?,?,?,?)", collection, id, kind === "text" ? `~${field}` : field, file);
      }
    for (const row of this.db.all("SELECT collection, record, before, after FROM journal WHERE collection IS NOT NULL AND (instr(after, 'file_') OR instr(before, 'file_'))"))
      for (const file of mentions([row.before, row.after]))
        this.db.all("INSERT OR IGNORE INTO file_uses(file,collection,record) VALUES(?,?,?)", file, row.collection!, row.record!);
    this.useBlueprint(at);
    this.db.all("UPDATE files SET used = 1 WHERE EXISTS(SELECT 1 FROM file_uses WHERE file = files.id)");
    for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0")) this.weigh(String(id), at);
  }

  canUpload(actor: Actor) {
    return this.uploadMax(actor) !== 0;
  }

  /** The largest file this actor may send. 0 is none, null has no limit. */
  uploadMax(actor: Actor): number | null {
    if (this.home.runsWorkspace(actor)) return null;
    const may = this.home.role(actor)?.upload;
    if (!may) return 0;
    return may === true ? (actor.kind === "public" ? PUBLIC_FILE : null) : fileSize(may);
  }

  private mayNotUpload = (): never => fail("forbidden", "You may not upload files", "The role needs upload: true in the blueprint, or the largest file, such as \"50mb\".");

  assertUpload(actor: Actor, size: number) {
    const max = this.uploadMax(actor);
    if (max === 0) this.mayNotUpload();
    if (max !== null && size > max) fail("too_large", voiceOf(actor).t("fileTooLarge", { size: showSize(max) }), undefined, undefined, { entry: "fileTooLarge", values: { size: showSize(max) } });
    if (actor.kind === "public") {
      const waiting = this.db.all("SELECT (SELECT coalesce(sum(size), 0) FROM files WHERE by = 'public' AND used IS NULL AND gone = 0) + (SELECT coalesce(sum(size), 0) FROM uploads WHERE by = 'public') n")[0]!.n;
      if (Number(waiting) + size > PUBLIC_UNUSED) fail("too_many", voice(actor.lang).t("filesFull"), "Uploads by visitors that no record uses are cleared after 7 days.", undefined, { entry: "filesFull" });
    }
    this.home.countWrite(actor);
  }

  add(actor: Actor, file: { id: string; name: string; type: string; size: number }, store = OWN) {
    this.db.all("INSERT INTO files(id,name,type,size,by,at,store) VALUES(?,?,?,?,?,?,?)", file.id, file.name, file.type, file.size, sender(actor), this.home.time().toISOString(), store);
    this.weigh(file.id, this.home.time().toISOString());
    return { file: { id: file.id, name: file.name, type: file.type, size: file.size } };
  }

  /** An upload in parts that has not ended, by its id or by what is being sent. */
  upload(actor: Actor, which: string | { file: { name: string; type: string; size: number }; mark: string }) {
    const by = sender(actor);
    // Visitors all look the same, so they can only go on with an id.
    if (typeof which !== "string" && (!which.mark || by === "public")) return null;
    return this.partsOf(typeof which === "string"
      ? this.db.all("SELECT * FROM uploads WHERE id = ? AND by = ? AND kind != 'move'", which, by)[0]
      : this.db.all("SELECT * FROM uploads WHERE by = ? AND name = ? AND type = ? AND size = ? AND mark = ? AND kind = 'new'", by, which.file.name, which.file.type, which.file.size, which.mark)[0]);
  }

  /** A file on its way from one store to another. */
  moving = (id: string) => this.partsOf(this.db.all("SELECT * FROM uploads WHERE id = ? AND kind = 'move'", id)[0]);

  private partsOf(r: SqlRow | undefined) {
    if (!r) return null;
    const parts = new Map(this.db.all("SELECT n, tag FROM upload_parts WHERE upload = ?", r.id!).map((p) => [Number(p.n), String(p.tag)]));
    return { id: String(r.id), size: Number(r.size), partSize: Number(r.part_size), token: String(r.token), store: String(r.store), parts };
  }

  beginUpload(actor: Actor | null, u: { id: string; name: string; type: string; size: number; partSize: number; token: string; store: string; kind: "new" | "restore" | "move"; mark: string }) {
    this.db.all("INSERT OR REPLACE INTO uploads(id,name,type,size,by,at,part_size,token,store,kind,mark) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      u.id, u.name, u.type, u.size, actor ? sender(actor) : "", this.home.time().toISOString(), u.partSize, u.token, u.store, u.kind, u.mark);
    this.db.all("DELETE FROM upload_parts WHERE upload = ?", u.id);
  }

  addPart(id: string, n: number, tag: string) {
    this.db.all("INSERT OR REPLACE INTO upload_parts(upload,n,tag) SELECT id, ?, ? FROM uploads WHERE id = ?", n, tag, id);
  }

  endUpload(id: string) {
    this.db.all("DELETE FROM uploads WHERE id = ?", id);
    this.db.all("DELETE FROM upload_parts WHERE upload = ?", id);
  }

  finishUpload(actor: Actor, id: string): Data {
    return this.db.tx(() => {
      const row = this.db.all("SELECT * FROM uploads WHERE id = ?", id)[0];
      // Two answers to the same last request: the first one did the work.
      if (!row) return { file: this.info(id) };
      this.endUpload(id);
      if (row.kind === "restore") {
        this.placed(id, String(row.store));
        return { file: this.info(id), stored: true };
      }
      return this.add(actor, { id, name: String(row.name), type: String(row.type), size: Number(row.size) }, String(row.store));
    });
  }

  owns(actor: Actor, id: string) {
    return this.db.all("SELECT 1 FROM files WHERE id = ? AND by = ? AND gone = 0", id, sender(actor)).length > 0;
  }

  /** A link with which someone sends files from any browser, for a day. What arrives belongs to the one who made the link. */
  uploadLink(actor: Actor) {
    if (!this.canUpload(actor)) this.mayNotUpload();
    const until = this.home.time().getTime() + DAY;
    return {
      path: `/upload#up_${actor.id}.${until}.${this.uploadSign(actor.id, until)}`, hours: 24,
      message: "Give this link to the person. They choose files there. When they say it is done, call files to get the ids.",
    };
  }

  private uploadSign = (member: string, until: number) => this.home.sign(`upload:${member}:${until}`);

  uploader(link: string): Actor {
    const [, id = "", until = "", sign = ""] = /^up_([\w-]+)\.(\d+)\.([\w-]+)$/.exec(link) ?? [];
    const actor = Number(until) > this.home.time().getTime() && same(this.uploadSign(id, Number(until)), sign) ? this.home.member(id) : null;
    return actor ?? failTo("linkEnded", "unauthorized", "This link no longer works");
  }

  /** What is stored: everything for those who run the workspace, their own uploads for others. */
  list(actor: Actor, input: Data): Data {
    const all = this.home.runsWorkspace(actor);
    if (!all && !this.canUpload(actor)) this.mayNotUpload();
    const limit = Math.min(Number(input.limit ?? 20), PAGE_MAX);
    const mine = all ? "" : " AND by = ?1";
    const who = all ? [] : [sender(actor)];
    const free = "NOT EXISTS(SELECT 1 FROM links WHERE file = files.id)";
    const rows = this.db.all(
      `SELECT * FROM files WHERE gone = 0${mine}${input.unused ? ` AND ${free}` : ""}${input.before ? ` AND id < ?${who.length + 1}` : ""} ORDER BY ${input.largest ? "size DESC, id DESC" : "id DESC"} LIMIT ${limit + 1}`,
      ...who, ...(input.before ? [String(input.before)] : []));
    const total = this.db.all(`SELECT count(*) n, coalesce(sum(size), 0) bytes, coalesce(sum(CASE WHEN ${free} THEN size END), 0) unused FROM files WHERE gone = 0${mine}`, ...who)[0]!;
    const left = all && this.stores.length ? this.db.all(`SELECT count(*) n, coalesce(sum(size), 0) bytes FROM files WHERE gone = 0 AND ${this.elsewhere}`)[0]! : null;
    return {
      files: rows.slice(0, limit).map((r) => ({
        id: r.id, name: r.name, type: r.type, size: r.size, at: r.at, by: r.by, ...(r.due_at ? { deletedAfter: r.due_at } : {}),
        usedIn: this.db.all("SELECT collection, record, field FROM links WHERE file = ? LIMIT 5", r.id!).filter((l) => all || (l.collection && this.home.visible(actor, String(l.collection), String(l.record)))).map((l) => (l.collection ? { collection: l.collection, id: l.record, field: String(l.field).replace("~", "") } : l.field === "~archive" ? { archive: true } : l.record === "blueprint" ? { blueprint: true } : { prepared: l.record })),
      })),
      ...(rows.length > limit && !input.largest ? { next: rows[limit - 1]!.id } : {}),
      total: { count: total.n, bytes: total.bytes, unusedBytes: total.unused },
      ...(left && Number(left.n) ? { moving: { count: left.n, bytes: left.bytes, } } : {}),
      ...(all && this.problem ? { problem: this.problem } : {}),
    };
  }

  /** Whether a plugin shows it to everyone. */
  shown(id: string): boolean {
    const file = id && this.db.all("SELECT type FROM files WHERE id = ?", id)[0];
    return !!file && this.home.shows(id, String(file.type));
  }

  /** A file is visible to whoever can read the field that uses it, and to the one who uploaded it. */
  canOpen(actor: Actor, id: string): boolean {
    if (this.home.runsWorkspace(actor)) return true;
    const own = this.db.all("SELECT by, at FROM files WHERE id = ?", id)[0];
    if (this.shown(id)) return true;
    const links = this.db.all("SELECT collection, record, field FROM links WHERE file = ?", id);
    if (own?.by === actor.id && (actor.kind !== "public" || !links.length)) return true;
    return links.some((l) => {
      const collection = String(l.collection);
      if (!collection && l.record !== "blueprint") {
        return l.field === "changes" && this.home.sharesPrepared(actor, String(l.record));
      }
      return this.home.blueprint.collections[collection] !== undefined &&
        this.home.readable(actor, collection).has(String(l.field)) && this.home.visible(actor, collection, String(l.record)) !== null;
    });
  }

  info(id: string) {
    const r = this.db.all("SELECT * FROM files WHERE id = ?", id)[0];
    if (r?.gone) return fail("not_found", `The file "${id}" was deleted${r.gone_at ? ` on ${String(r.gone_at).slice(0, 10)}` : ""}`);
    return r ? { id, name: String(r.name), type: String(r.type), size: Number(r.size), store: String(r.store ?? OWN) } : fail("not_found", `There is no file "${id}"`);
  }

  get(actor: Actor, id: string) {
    if (!this.db.all("SELECT 1 FROM files WHERE id = ?", id).length || !this.canOpen(actor, id)) return fail("not_found", `There is no file "${id}"`);
    return this.info(id);
  }

  /** The file a field holds now. The address stays when the file is replaced, and undo brings the old one back. */
  at(actor: Actor, collection: string, record: string, field: string) {
    const def = Object.hasOwn(this.home.blueprint.collections, collection) ? this.home.blueprint.collections[collection]!.fields[field] : undefined;
    const row = def?.type === "file" && this.home.readable(actor, collection).has(field) ? this.home.visible(actor, collection, record) : null;
    const id = [row?.[field] ?? []].flat()[0];
    return id ? this.info(String(id)) : fail("not_found", "There is no file here");
  }

  /** A link for a person. A browser without a key can open this one file. Long enough to watch a film, short enough to forget. */
  link(actor: Actor, id: string) {
    const { name, type } = this.get(actor, id);
    const minutes = /^(audio|video)\//.test(type) ? 240 : 15;
    const until = this.home.time().getTime() + minutes * 60_000;
    return { name, type, path: `/files/${id}?until=${until}&sign=${this.fileSign(id, until)}`, minutes };
  }

  private fileSign = (id: string, until: number) => this.home.sign(`file:${id}:${until}`);

  linked(id: string, until: number, sign: string) {
    if (!(until > this.home.time().getTime()) || !same(this.fileSign(id, until), sign)) return fail("not_found", "This link no longer works");
    return this.get(SYSTEM_ACTOR, id);
  }

  /** Clears what nothing has used for its whole time. A request still waiting for an answer keeps its files a little longer. */
  sweep(now: Date) {
    for (const { id } of this.db.all("SELECT id FROM files WHERE gone = 0 AND due_at <= ? LIMIT 50", now.toISOString()))
      if (this.db.all("SELECT 1 FROM changes WHERE finished_at IS NULL AND state = 'waiting' AND (instr(steps, ?1) OR instr(basis, ?1)) LIMIT 1", id!).length)
        this.db.all("UPDATE files SET due_at = ? WHERE id = ?", new Date(now.getTime() + DAY).toISOString(), id!);
      else this.db.all("UPDATE files SET gone = 1 WHERE id = ?", id!);
  }

  // Where contents are. The one in use comes first. Set by whoever runs the workspace, never by the blueprint.
  stores: string[] = [];
  /** What is wrong with the settings of the file store. */
  private wrongSettings: string | null = null;
  /** A store that has a check, and has not passed it yet. Until then files stay where they were going. */
  unproven: string | null = null;

  /** Says where files go. The workspace itself never talks to a store. */
  useStores({ blobs, others = [], problem }: { blobs: Blobs | null; others?: Blobs[]; problem?: string }) {
    this.places = [blobs, ...others].filter((b) => b !== null);
    this.stores = [blobs, ...others].filter((b) => b !== null).map((b) => b.name);
    this.wrongSettings = problem ?? null;
    this.unproven = blobs?.check && recall(this.db, "files_store") !== blobs.name ? blobs.name : null;
  }
  /** Where the contents of files are, for work that reads them. */
  places: Blobs[] = [];
  async content({ id, store }: { id: string; store: string }): Promise<Content> {
    const body = await this.places.find((p) => p.name === store)?.get(id);
    return body ?? fail("not_found", "The content of the file is missing");
  }
  proven(name: string) {
    remember(this.db, "files_store", name);
    this.unproven = null;
  }

  private get elsewhere() {
    return `coalesce(store, '${OWN}') IN (${this.stores.slice(1).map((n) => `'${n.replace(/'/g, "''")}'`).join(",") || "NULL"})`;
  }
  private get reachable() {
    return `coalesce(store, '${OWN}') IN ('',${this.stores.map((n) => `'${n.replace(/'/g, "''")}'`).join(",") || `'${OWN}'`})`;
  }

  gone() {
    return this.db.all(`SELECT id, coalesce(store, '${OWN}') store FROM files WHERE gone = 1 AND ${this.reachable} LIMIT 100`).map((r) => ({ id: String(r.id), store: String(r.store) }));
  }

  forget(id: string) {
    this.db.all("UPDATE files SET gone = 2, due_at = NULL, gone_at = ? WHERE id = ? AND gone = 1", this.home.time().toISOString(), id);
  }

  /** Stores drop unfinished uploads after 7 days, so forget them a little earlier. */
  staleUploads() {
    return this.db.all("SELECT id, store, token FROM uploads WHERE at < ? AND kind != 'move' LIMIT 100", new Date(this.home.time().getTime() - UPLOAD_MS).toISOString())
      .map((r) => ({ id: String(r.id), store: String(r.store), token: String(r.token) }));
  }

  misplaced() {
    if (this.stores.length < 2) return null;
    const r = this.db.all(`SELECT *, coalesce(store, '${OWN}') place FROM files WHERE gone = 0 AND ${this.elsewhere} LIMIT 1`)[0];
    return r ? { id: String(r.id), name: String(r.name), type: String(r.type), size: Number(r.size), store: String(r.place) } : null;
  }

  /** When a file or an upload next needs something done. */
  nextWake(): number[] {
    const now = this.home.time().getTime();
    const due = this.db.all("SELECT min(due_at) at FROM files WHERE gone = 0")[0]?.at;
    const parts = this.db.all("SELECT min(at) at FROM uploads WHERE kind != 'move'")[0]?.at;
    const work = this.gone().length > 0 || this.misplaced() !== null || this.unproven !== null;
    return [...(work ? [Math.max(now, this.pause?.until ?? 0)] : []), ...(parts ? [Date.parse(String(parts)) + UPLOAD_MS + 1000] : []), ...(due ? [Date.parse(String(due)) + 1000] : [])];
  }

  /** Records where the content is now. false when the file is gone. */
  placed(id: string, store: string) {
    return this.db.all("UPDATE files SET store = ? WHERE id = ? AND gone = 0 RETURNING id", store, id).length > 0;
  }

  // After a store fails, wait ten minutes instead of trying every few seconds.
  private get pause() {
    const text = recall(this.db, "files_rest");
    return text ? (JSON.parse(text) as { until: number; problem: string }) : null;
  }
  get problem() {
    return this.wrongSettings ?? this.pause?.problem ?? null;
  }
  resting() {
    return (this.pause?.until ?? 0) > this.home.time().getTime();
  }
  rest(problem: string | null) {
    if (problem === null) this.db.all("DELETE FROM meta WHERE key = 'files_rest'");
    else remember(this.db, "files_rest", JSON.stringify({ until: this.home.time().getTime() + 600_000, problem }));
  }
}
