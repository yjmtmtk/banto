import { PUBLIC } from "./actors.ts";
import { GUIDE, GUIDES } from "./assets.gen.ts";
import type { WriteOptions } from "./change.ts";
import { describe } from "./describe.ts";
import { ObantoError, fail } from "./errors.ts";
import { jsonSchema } from "./fields.ts";
import { finished, readCsv, runImports, STILL } from "./imports.ts";
import { openapi } from "./openapi.ts";
import { askOf } from "./rights.ts";
import type { Actor, Data } from "./types.ts";
import type { Workspace } from "./workspace.ts";

type Schema = Record<string, unknown>;
export interface Op {
  name: string;
  title: string;
  description: string;
  effect: "read" | "write" | "danger";
  /** The collection an action of the blueprint works on. */
  on?: string;
  /** Arguments the CLI takes in order, without names. */
  args: string[];
  input: Record<string, Schema>;
  required: string[];
  /** Whether this caller sees it. An operation out of sight cannot be called, even by name. */
  open: (workspace: Workspace, actor: Actor) => boolean;
  /** Whether AIs get it as a tool. Not what only a person decides, nor what returns a key. */
  mcp: boolean;
  /** It only passes something on, which has a reason and so on of its own. */
  bare?: boolean;
  run: (workspace: Workspace, actor: Actor, input: Data, options: WriteOptions) => unknown;
}

const text = (description: string): Schema => ({ type: "string", description });
const flag = (description: string): Schema => ({ type: "boolean", description });
const number = (description: string, minimum = 0): Schema => ({ type: "integer", minimum, description });
const object = (description: string): Schema => ({ type: "object", description });
/** Names that each have a text. */
const texts = (description: string): Schema => ({ type: "object", additionalProperties: { type: "string" }, minProperties: 1, description });
const strings = (description: string): Schema => ({ type: "array", items: { type: "string" }, description });

/** Many AI clients give up after 60 seconds without an answer. Return before that. */
export const WAIT_MAX = 45;
/** How many may wait at once in one workspace. Beyond that, the current state comes back at once. */
const WAITERS = 20;
/** Visitors have places of their own, so that they cannot take those of the AIs. */
const VISITORS = 10;
/** How deep an input may be nested. */
export const DEEP = 64;
/** How long an import is waited for before the answer says that it goes on. */
const PATIENCE = 20;
const waiting = { visitors: new WeakMap<Workspace, number>(), known: new WeakMap<Workspace, number>() };

const WRITE: Record<string, Schema> = {
  reason: text("Why, in one line. Kept in the journal"),
  requestId: text("A mark for this call, so that sending it again does not run it twice"),
  preview: flag("true returns what would change without changing it"),
};
/** What may also be asked with GET, because it changes nothing and shows no secret. */
export const SAFE = new Set(["describe", "openapi", "find", "get", "summarize", "free_time", "changes", "blueprint", "members", "messages", "file_link", "files", "history", "reads", "erasures"]);
/** What an app made elsewhere may use of these. Actions of the workspace come beside them. How the workspace works, its people and its keys are not for it, whoever signed in. */
const OUTSIDE = new Set(["describe", "openapi", "find", "get", "summarize", "free_time", "create", "update", "delete", "history", "changes", "file_link", "files"]);
/** What a copy for a trial does not do: keys and ways in are those of the real workspace, and so are files and what leaves it. */
const REAL_ONLY = new Set(["invite", "issue_key", "revoke_key", "end_session", "hook_secret", "dump", "load", "export_csv", "import_csv", "read_csv", "file_link", "upload_link", "delete_file", "preview_link", "retry", "start_trial", "in_trial", "end_trial"]);
const collection = text("Name of the collection");
const id = text("id of the record");
const itsId = text("id of the record. Leave it out where describe says single, since there is only one");
const version = number("The version you read. If a field you write has changed since, you get conflict. What others changed beside it comes back in meanwhile. For delete and actions, any change counts");
const WHERE = "A condition, such as state == 'open' and total >= 1000";

const keeper = (workspace: Workspace, actor: Actor) => ["owner", "banto"].includes(actor.role);
/** What the owner and banto can also do as another member would, to check a role: look, and try what writes. */
const AS_OTHERS = new Set(["describe", "find", "get", "summarize", "free_time", "history", "changes", "create", "update", "delete", "restore"]);
const LOOK_AS = { as: text("For the owner and banto, to check a role: answers as this member would see it, or as a visitor with public") };
const TRY_AS = { as: text("For the owner and banto, to check a role: only tries it, as this member, or as a visitor with public. Never saves") };

const owner = (_: Workspace, actor: Actor) => actor.role === "owner" && actor.kind === "person";
const verb = (...verbs: ("read" | "create" | "update" | "delete")[]) => (workspace: Workspace, actor: Actor) =>
  Object.keys(workspace.blueprint.collections).some((c) => verbs.some((v) => workspace.grants(actor, c, v).length));
const has = (flagName: "journal" | "undo") => (workspace: Workspace, actor: Actor) =>
  keeper(workspace, actor) || workspace.roles(actor).some((role) => role[flagName] === true);

function op(
  name: string, title: string, description: string, effect: Op["effect"],
  input: Record<string, Schema>, required: string[], open: Op["open"], run: Op["run"], more: Partial<Op> = {},
): Op {
  return {
    name, title, description, effect, required, open, run,
    input: { ...input, ...(effect !== "read" && !more.bare ? WRITE : {}), ...(!AS_OTHERS.has(name) ? {} : effect !== "read" ? TRY_AS : LOOK_AS) },
    args: required, mcp: true, ...more,
  };
}

/** Undoing an import takes a while. Any other undo is done at once. */

/** Whoever may send files and create or change records may bring them in as a file. */
const imports = (workspace: Workspace, actor: Actor) => actor.kind !== "public" && workspace.shelf.canUpload(actor) && verb("create", "update")(workspace, actor);
/** Looking into a file comes first, before there is a collection for it. */
const looks = (workspace: Workspace, actor: Actor) => imports(workspace, actor) || keeper(workspace, actor);
const FORMAT = {
  header: number("The line of the file the headings are on. 1 unless set, 0 when there are none; the columns are then called #1, #2 and so on"),
  delimiter: text("What separates the cells. Found out unless set"),
  encoding: text("utf-8, shift_jis or utf-16le. Found out unless set"),
};

/** Whether they write at all, directly or through actions. */
const writes = (workspace: Workspace, actor: Actor) => actor.kind !== "public" && (verb("create", "update", "delete")(workspace, actor) || Object.keys(workspace.blueprint.actions ?? {}).some((a) => workspace.runGrants(actor, a).length));

/** Reads one step of prepare the way the operation itself would. */
function planned(workspace: Workspace, actor: Actor, change: Data, i: number): Data {
  const { op: name, ...sent } = change;
  const found = [...STANDARD.filter((o) => ["create", "update", "delete"].includes(o.name) && o.open(workspace, actor)), ...custom(workspace, actor)].find((o) => o.name === name);
  if (!found) return fail("invalid", `Step ${i + 1}: op must be create, update, delete or an action you can run`);
  const input = named(workspace, actor, found, sent);
  for (const key of Object.keys(WRITE)) if (key in input) fail("invalid", `Step ${i + 1}: ${key} goes with prepare, not with one step`);
  assertInput(found, input);
  if ((name === "update" || name === "delete") && typeof input.id !== "string") fail("invalid", `Step ${i + 1}: ${name} needs one id here`);
  if (name === "update" && !input.data) fail("invalid", `Step ${i + 1}: data is required`);
  if (STANDARD.includes(found)) return { op: name, input };
  const { id, version, ...given } = input;
  return { op: `run.${name}`, input: { ...(id === undefined ? {} : { id }), ...(version === undefined ? {} : { version }), input: given } };
}

function previewLink(workspace: Workspace, actor: Actor, input: Data): Data {
  const { look, until } = workspace.drafts.link(actor, input);
  // What visitors may read of a collection, but not of this record.
  const hidden = workspace.drafts.inside(look, (records) => records.filter(({ collection, id }) => workspace.sight(PUBLIC, collection) && !workspace.visible(PUBLIC, collection, id)));
  const path = `/preview/${look.token}`;
  return {
    path, at: look.at.toISOString(), until,
    message: `${look.set ? "Give this link to the person. It shows every change, before and after. " : ""}Whoever has it can open it, so it is only for those who may see it. It ends with the release. A website or an app shows its own pages as they will be when it asks ${path}/api/<operation> instead of /api/<operation>, with POST.`,
    ...(hidden.length ? { hidden, note: "Visitors will not see the records in hidden, even after the release. If they should, prepare what is missing too, such as the action that publishes them." } : {}),
  };
}

/** A blueprint as it was sent, or the one a trial leads to. */
const given = (workspace: Workspace, input: Data, run: (rules: Data) => Data): Data | Promise<Data> =>
  input.fromTrial === true ? workspace.trial.taking(input).then((rules) => workspace.stacks.reaching(() => run(rules))).then((result) => ({ ...result, fromTrial: "Only the blueprint comes over. Records, and roles given to members in the trial, stay in the copy until end_trial." })) : run(input);

/** The standard operations. HTTP, MCP and the CLI all work from this table alone. */
export const STANDARD: Op[] = [
  op("guide", "How to do larger work", "Returns a short guide for one kind of work: setting up a workspace, bringing records in, looking after a workspace, or using it from a program or a website. Without topic, lists them.", "read",
    { topic: text("Name of the guide") }, [], (_, actor) => actor.kind !== "public", (workspace, _, input) => {
      const topics: Record<string, string> = { ...GUIDES, blueprint: GUIDE };
      if (input.topic === undefined) return { topics: Object.fromEntries(Object.entries(topics).map(([name, body]) => [name, /^# (.+)/.exec(body)?.[1] ?? name])) };
      const topic = String(input.topic);
      return { guide: Object.hasOwn(topics, topic) ? topics[topic] : fail("not_found", `There is no guide "${topic}"`, `You can use: ${Object.keys(topics).join(", ")}`) };
    }, { args: ["topic"] }),

  op("describe", "What this workspace can do", "Returns your role, the collections and fields you can use, and the actions you can run. Call it first.", "read",
    { collection: text("Only this collection, in detail") }, [], () => true,
    (workspace, actor, input) => describe(workspace, actor, input.collection as string | undefined), { args: ["collection"] }),

  op("openapi", "OpenAPI", "Returns this workspace as an OpenAPI 3.1 description: the collections, actions and files you may use. For writing a program.", "read", {}, [], () => true,
    (workspace, actor) => openapi(workspace, actor, available(workspace, actor), SAFE), { mcp: false }),

  op("find", "Find", "Returns the records that match. For more, pass next as cursor.", "read", {
    collection, where: text(WHERE), search: text("Words to look for in text fields"),
    sort: text("Order. - means descending, such as -createdAt,name"), limit: number("How many. 50 unless set, 500 at most", 1),
    cursor: text("next from the last answer"), fields: strings("Only these fields. Everything you may read unless set"), expand: strings("References to return as records instead of ids"), html: flag("Return Markdown fields as HTML"),
  }, ["collection"], verb("read"), (workspace, actor, input) => workspace.find(actor, input)),

  op("get", "Read one record", "Returns one record, by its id, or by field and value. By these it also finds a record that had the value before, if visitors may read the collection, and says moved: true: the address of a page that changed.", "read",
    { collection, id: itsId, field: text("Instead of id: a unique text field, such as slug"), value: text("With field: its value"), fields: strings("Only these fields. Everything you may read unless set"), expand: strings("References to return as records instead of ids"), html: flag("Return Markdown fields as HTML") },
    ["collection"], verb("read"), (workspace, actor, input) => workspace.get(actor, input), { args: ["collection", "id"] }),

  op("summarize", "Summarize", "Returns counts, sums, averages and the like, by group. Use this instead of reading records and adding them up.", "read", {
    collection, where: text(WHERE), group: strings("What to group by, such as [\"category\", \"month(soldAt)\", \"product.name\"]"),
    measures: texts('Names and measures, such as {"sales": "sum(price * qty)", "orders": "count()"}'), sort: text("Order, by a group or a measure. - means descending"),
  }, ["collection"], verb("read"), (workspace, actor, input) => workspace.summarize(actor, input)),

  op("free_time", "Find free times", "Returns when something can still be booked: a room, a person, a machine. It goes by the noOverlap of the collection that holds the bookings, the same rule that refuses one. Each answer is a stretch in which a booking of that length fits anywhere; left says how many are free all the way through.", "read", {
    collection: text("The collection that holds the bookings"), from: text("From this date or time. Now unless set"), to: text("Up to this time, or through this day"),
    length: text("How long it has to be free, such as 90m, 2h or 3d"), by: object('Whose time: values for the fields the rule goes by, such as {"room": "room_…"}. Leave one out to look at every choice'),
    where: text("Which records to look at for the field left out, such as seats >= 4"), amount: { type: "number", description: "How many are needed at the same time. 1 unless set" },
    hours: object('Only within these hours, by the clock of the workspace: {"open": "10:00", "close": "18:00", "days": [1, 2, 3, 4, 5]}. 1 is Monday'), limit: number("How many stretches. 20 unless set, 200 at most", 1),
    rule: number("Which rule, when noOverlap has several. 1 unless set", 1),
  }, ["collection", "to"], (workspace, actor) => workspace.bookable(actor).length > 0, (workspace, actor, input) => workspace.freeTime(actor, input)),

  op("create", "Create", "Creates records: one with data, up to 500 with records (all of them or none).", "write",
    { collection, data: object("Fields and values"), records: { type: "array", items: { type: "object" }, description: "A list of fields and values" } },
    ["collection"], verb("create"), (workspace, actor, input, options) => workspace.create(actor, input, options)),

  op("update", "Update", "Changes only the fields you send. null empties a field. One record with id and data, or up to 500 with records (all of them or none).", "write",
    { collection, id: itsId, version, data: object("Fields to change and their values"), records: { type: "array", items: { type: "object" }, description: 'Each is { "id": "…", "data": {…} }' } }, ["collection"], verb("update"),
    (workspace, actor, input, options) => workspace.update(actor, input, options), { args: ["collection", "id"] }),

  op("delete", "Delete", "Deletes a record, or up to 500 with ids (all of them or none). undo brings them back.", "danger",
    { collection, id: itsId, version, ids: { type: "array", items: { type: "string" }, description: "Ids of several records" } }, ["collection"],
    verb("delete"), (workspace, actor, input, options) => workspace.delete(actor, input, options), { args: ["collection", "id"] }),

  op("changes", "See changes", "Returns what is open and what was done, newest first: who, what, when and why. state is prepared, waiting (for a person), planned (for a time), running (a long import), done, declined, withdrawn or failed. yourPersonCanDecide marks those the person you work for decides: give them the url. With change, returns one of them whole; with wait too, as soon as it no longer waits or runs. How much you see goes by your role; what you did yourself you always find.", "read", {
    change: text("id of one change, from the answer that made it"), state: text("Only these. Left out, what is open and then what was done"), collection, id, by: text("id of the member"),
    before: number("next from the last answer"), limit: number("How many. 50 unless set", 1), wait: number(`With change: seconds to wait until it is decided and has run. ${WAIT_MAX} at most`),
  }, [], () => true, (workspace, actor, input) => workspace.listing.list(actor, input), { args: ["change"] }),

  op("withdraw", "Take a change back before it happens", "Ends what still waits for a person, so that nobody can approve it any more. What is planned is only prepared again, and what is prepared is thrown away. For what was done, use undo.", "write",
    { change: text("id of the change"), note: text("Why") }, ["change"], (_, actor) => actor.kind !== "public",
    (workspace, actor, input, options) => workspace.listing.withdraw(actor, String(input.change), (input.note as string | undefined) ?? options.reason ?? null, options), { args: ["change"] }),

  op("decide", "Decide a request", "Approves or declines what waits. Only a person can.", "read",
    { change: text("id of the change"), approve: flag("true approves, false declines"), note: text("A note"), round: number("From changes, when it was asked more than once: which of them was looked at", 1) }, ["change", "approve"],
    (workspace, actor) => actor.kind === "person" && (actor.role === "owner" || workspace.roles(actor).some((role) => role.approve) || [...Object.values(workspace.blueprint.actions ?? {}), ...Object.values(workspace.blueprint.collections)].some((d) => d.approver)),
    (workspace, actor, input) => workspace.requests.decide(actor, input), { mcp: false, args: ["change"] }),

  op("end_session", "Stop confirming in the conversation", "Ends the time in which confirmations can be answered in the conversation. The next one needs the person's device. Use it when they ask to lock or close it.", "write",
    {}, [], (_, actor) => actor.kind !== "public", (workspace, actor, _, options) => (options.preview ? { preview: true } : workspace.people.endSession(actor))),

  op("file_link", "Show a file to a person", "Makes a link to a file that a person can open in a browser for 15 minutes, or 4 hours for video and sound.", "read", { id: text("id of the file") }, ["id"],
    (_, actor) => actor.kind !== "public", (workspace, actor, input) => workspace.shelf.link(actor, String(input.id))),

  op("upload_link", "Let a person send files", "Makes a link to a page where a person chooses files on their phone or computer, of any size. For when a file cannot come through the conversation. Good for 24 hours.", "read", {}, [],
    (workspace, actor) => actor.kind !== "public" && workspace.shelf.canUpload(actor), (workspace, actor) => workspace.shelf.uploadLink(actor)),

  op("files", "See files", "Returns stored files, newest first, where each is used, when an unused one will be deleted, and how much space all take. Those who do not run the workspace see what they sent.", "read",
    { unused: flag("true returns only files that nothing uses"), largest: flag("true puts the largest first"), limit: number("How many. 20 if left out", 1), before: text("next from the last answer") }, [],
    (workspace, actor) => actor.kind !== "public" && workspace.shelf.canUpload(actor), (workspace, actor, input) => workspace.shelf.list(actor, input)),

  op("delete_file", "Delete a file for good", "Deletes the content of a file at once, also from earlier versions of records. Cannot be undone. A record that uses it goes on without it. For files sent by mistake. An unused file needs no deleting, because it goes by itself.", "danger",
    { id: text("id of the file") }, ["id"], (workspace, actor) => actor.kind !== "public" && workspace.shelf.canUpload(actor), (workspace, actor, input, options) => workspace.eraser.file(actor, input, options), { args: ["id"] }),

  op("read_csv", "Look into a CSV file", "Returns the headings, the first rows and the number of rows of a CSV file that was uploaded, and the choices in columns with few different values. With collection, also suggests which column goes to which field. The first step of an import. The rows stay out of the conversation.", "read",
    { file: text("id of the file"), collection: text("Where the rows should go"), ...FORMAT }, ["file"], looks, (workspace, actor, input) => readCsv(workspace, actor, input), { args: ["file", "collection"] }),

  op("import_csv", "Import a CSV file", "Creates or updates records from the rows of a CSV file that was uploaded. Tries every row first. If one does not fit, saves nothing and lists what is wrong by line. All of it is one change, and one undo takes it back. Try it with preview: true first. A large file goes on by itself after the answer: state is running then, and changes says how it goes.", "write", {
    file: text("id of the file"), collection,
    columns: texts('Which column goes to which field: {"Heading": "field"}. A reference is found through one of its fields, such as {"Customer no.": "customer.code"}. Without it, headings that are the name or label of a field are used'),
    key: text("A field with unique: true, or id. Rows whose value exists already update that record, the others create one"),
    data: object("Fields with the same value in every row"),
    skip: flag("true brings in the rows that fit and leaves out the others. They are listed"),
    create: flag("false only updates. A row whose key is unknown does not fit"),
    clear: flag("true empties the field where a cell is empty. Otherwise an empty cell changes nothing"),
    dates: text("How 1/2/2026 is meant: mdy or dmy. Dates that begin with the year need nothing"),
    decimal: text('"," when 1.200,50 means one thousand two hundred and a half'),
    hooks: flag("true sends the messages of hooks and runs what when sets off, for every record. Otherwise an import does neither"),
    ...FORMAT,
  }, ["file", "collection"], imports, (workspace, actor, input, options) => finished(workspace, actor, workspace.imports.start(actor, input, options), PATIENCE), { args: ["file", "collection"] }),

  op("export_csv", "Export a CSV file", "Makes a link to a CSV file with all records that match, for a person to open in Excel. Good for 15 minutes. It has what you may read. Pass the link on instead of reading the records.", "read", {
    collection, where: text(WHERE), search: text("Words to look for in text fields"), sort: text("Order. - means descending, such as -createdAt,name"),
    columns: texts('Headings and fields, in order: {"Name": "name", "Customer": "customer.name"}. All fields unless set, with their labels, and the id so that the file can be imported again with key: id'),
    encoding: text("utf-8 (Excel opens it) or shift_jis for older programs. utf-8 unless set"),
    reason: text("What it is for, in one line. Kept where the workspace takes down exports"),
  }, ["collection"], (workspace, actor) => actor.kind !== "public" && verb("read")(workspace, actor), (workspace, actor, input) => workspace.exportCsv(actor, input)),

  op("history", "See the versions of a record", "Returns who changed one record, when and what, newest first. With version, returns the record as it was then. With version and compare, returns only what differs between the two.", "read", {
    collection, id: itsId, version: number("Return this version"), compare: number("Compare version with this one. 0 is the current one"), before: number("next from the last answer"), limit: number("How many. 20 unless set", 1),
  }, ["collection"], verb("update"), (workspace, actor, input) => workspace.past.versions(actor, input), { args: ["collection", "id"] }),

  op("reads", "See who read what", "For collections with reads: who read how many different records on which day, newest first. With collection and id, who read that record. With collection and day, which records were read.", "read", {
    collection, id, by: text("id of the member"), day: text("A date. Returns the records read on it"), from: text("From this date on. The last 30 days unless set"), limit: number("How many. 100 unless set, 500 at most", 1), cursor: text("With day: next from the last answer"),
  }, [], (workspace, actor) => workspace.reads.mayLook(actor), (workspace, actor, input) => workspace.reads.list(actor, input), { args: ["collection", "id"] }),

  op("erasures", "See what will be erased", "For collections with erase: which records are due and when they go, and which stay though their time is up, because others refer to them. Only ids. Correcting a record or the rule before that day keeps it.", "read", {
    collection: text("Only this collection"), limit: number("How many records of each. 50 unless set, 500 at most", 1),
  }, [], (workspace, actor) => keeper(workspace, actor) && workspace.expiry.any(), (workspace, _, input) => workspace.expiry.list(input), { args: ["collection"] }),

  op("restore", "Go back to an earlier version", "Puts one record back to an earlier version, even when it changed several times since. It becomes a new version, so nothing is lost and undo works. States and other locked fields stay as they are now.", "write",
    { collection, id: itsId, version: number("The version to go back to, from history") }, ["collection", "version"], verb("update"), (workspace, actor, input, options) => workspace.past.restore(actor, input, options), { args: ["collection", "id", "version"] }),

  op("prepare", "Prepare a change for later", "Puts steps aside without doing them: the next version of a page, new prices, new terms. Everyone keeps seeing the current state until release does them all at once. The steps are tried right away, and problems come back. withdraw throws it away.", "write", {
    change: text("id of a prepared change, to add to it. Left out, starts a new one"), name: text("What it is for, such as Spring prices"),
    steps: { type: "array", items: { type: "object" }, description: 'Each is an operation with its input: { "op": "update", "collection": "…", "id": "…", "data": {…} }. op is create, update, delete, or an action of this workspace. The id of a create comes back, and later steps can use it. Sending a field again replaces it' },
    drop: { type: "array", items: { type: "integer" }, description: "Numbers (n) of steps to take out" },
  }, [], writes, (workspace, actor, input, options) => workspace.drafts.prepare(actor, input.steps ? { ...input, steps: (input.steps as Data[]).map((c, i) => planned(workspace, actor, c, i)) } : input, options)),

  op("preview_link", "Show how it will look", "Makes a link for prepared changes, a time, or both. A person who opens it sees every change, before and after. A website or an app that asks the same address gets what visitors will get then. Only whoever has the link sees it. Forms work there, but nothing is kept.", "read", {
    change: text("id of the prepared change"), at: text("The time to look at. Left out, the planned time, or now"),
    days: number("How long the link works. 7 unless set, 30 at most", 1),
  }, [], writes, previewLink, { args: ["change"] }),

  op("release", "Release a prepared change", "Does all its steps in one go, now or at a time. If the computer was off at that time, it happens at the next start. The usual rules, permissions and approvals apply, and a yes that comes after the time is too late. If someone changed the same field meanwhile, you get conflict. undo takes the release back, and the steps are prepared again.", "write", {
    change: text("id of the prepared change"), at: text("When, such as 2027-04-01T00:00. Left out, now"),
  }, ["change"], writes, (workspace, actor, input, options) => workspace.drafts.release(actor, input, options), { args: ["change"] }),

  op("catch_up", "See what others did", "Returns what other AIs and people changed since this connection last looked, what was decided about its requests, open notes, and work that is taken. The workspace remembers the place. describe includes the same at the start.", "read",
    {}, [], (_, actor) => actor.kind !== "public", (workspace, actor) => workspace.team.catchUp(actor)),

  op("note", "Leave a note or take work", "For working with other AIs. text leaves a note for whoever works here next, about a record or in general. take marks a record or a note as yours for a while, so that no other AI changes it. done closes it. Whoever can read the record can read its notes; a note without a record goes to your role and to those who run the workspace.", "write", {
    text: text("What is done, what is left, what to watch for. 600 characters at most"), collection, id, note: text("id of an open note, to take, change or close it"),
    take: text("How long you need, such as 30m. 8h at most. 0m lets go"), done: flag("true when the work is finished"), over: flag("true takes it over from another AI. Only when a person tells you to"),
  }, [], (_, actor) => actor.kind !== "public", (workspace, actor, input, options) => workspace.team.note(actor, input, options), { args: ["text"] }),

  op("undo", "Undo", "Takes back one whole change: the fields it wrote. What others changed beside them stays. If someone changed the same fields since, you get conflict, and details says who and to what. The newest change of the blueprint can be undone too.", "danger",
    { change: text("id of the change"), leaveChanged: flag("true takes back the records where nothing stands in the way, and leaves the others as they are") }, ["change"], has("undo"),
    (workspace, actor, input, options) => soon(workspace, actor, workspace.past.undo(actor, input, options))),

  op("blueprint", "Read the blueprint", "Returns the blueprint of the workspace. With guide: true, returns how to write one. Read that once before writing.", "read",
    { path: text("Only this part, such as roles or actions.book"), revision: number("An earlier revision"), guide: flag("Return the guide") }, [], keeper,
    (workspace, actor, input) => (input.guide ? { guide: GUIDE } : workspace.design.read(actor, input))),

  op("plan", "Try a change to the blueprint", "Returns what would change, what it does to existing records, and whether a person must approve. Changes nothing.", "read", {
    blueprint: object("The whole blueprint"), patch: object("What to change in the current blueprint. null removes"),
    rename: texts('Fields to rename, such as {"customers.tel": "phone"}'), show: object('Fields that roles are to see, such as {"orders.note": ["staff"]}. A new field shows only to roles named here or in their list'), revision: number("The revision to go back to"),
    fromTrial: flag("true takes over what was changed in the copy of the trial, and goes alone. Records stay as they are"),
  }, [], keeper, (workspace, actor, input) => given(workspace, input, (rules) => workspace.design.plan(actor, rules))),

  op("apply", "Change the blueprint", "Changes the blueprint. Usually send only what changes, in patch. Values of a removed field are kept and come back with it.", "write", {
    blueprint: object("The whole blueprint"), patch: object("What to change in the current blueprint. null removes"),
    rename: texts('Fields to rename, such as {"customers.tel": "phone"}'), show: object('Fields that roles are to see, such as {"orders.note": ["staff"]}. A new field shows only to roles named here or in their list'), revision: number("The revision to go back to"),
    baseRevision: number("The revision you read. If it has changed since, you get conflict"),
    fromTrial: flag("true takes over what was changed in the copy of the trial, and goes alone. Records stay as they are"),
  }, [], keeper, (workspace, actor, input, options) => given(workspace, input, (rules) => workspace.design.apply(actor, rules, options))),

  op("start_trial", "Start a trial", "Makes a copy of the whole workspace, in which changed rules are tried for some days while the real one goes on as it is. Records in the copy are real ones, copied: whoever reads there reads real data. Nothing leaves the copy: no message to other services, no notice to a phone. The real records never change by it. At the end apply with fromTrial: true takes the rules over, or end_trial throws all of it away. While there is a trial, days alone moves its end.", "write", {
    days: number("How many days it goes on. 30 unless set, 90 at most. Then the copy goes by itself", 1),
    blank: strings('Fields whose contents stay out of the copy, such as ["customers.name", "customers.tel"]. A text becomes the name of the field and a number, anything else is empty'),
  }, [], keeper, async (workspace, actor, input, options) => {
    const done = workspace.trial.start(actor, input, options);
    if (options.preview) return done;
    return { ...done, ...(await workspace.trial.status(actor)) };
  }),

  op("in_trial", "Work in the trial", "Runs an operation or an action in the copy of the trial instead of in this workspace: op is its name, input what it takes, just as here. Start with op: describe, since the rules there may differ. Everybody has the role there that they have here, unless it was changed there. Without op, tells how the trial stands and what it changed. Say to people that it happened in the trial.", "write", {
    op: text("The operation or action, such as describe, find, apply or an action of the copy"), input: object("What it takes, with its reason, preview and so on"),
  }, [], (workspace, actor) => actor.kind !== "public" && workspace.trial.on, async (workspace, actor, input) => {
    if (input.op === undefined) return workspace.trial.status(actor);
    return { inTrial: true, answer: await workspace.trial.call(actor, String(input.op), (input.input as Data | undefined) ?? {}, true) };
  }, { args: ["op"], bare: true }),

  op("end_trial", "End the trial", "Throws the copy away, with every record made in it. The answer lists the changes of the blueprint that were not taken over: they are gone afterwards. Try it with preview: true first.", "danger", {}, [],
    (workspace, actor) => keeper(workspace, actor) && workspace.trial.on, (workspace, actor, input, options) => workspace.trial.end(actor, input, options)),

  op("members", "See the members", "Returns the people and AIs, their roles, and when their keys expire. Never the keys themselves.", "read", {}, [], keeper,
    (workspace, actor) => workspace.people.list(actor)),

  op("messages", "See jobs and messages", "Returns when each job runs next and what went wrong with it, the messages waiting to be sent or that failed, what other services sent in, and what events set off.", "read", {}, [], keeper,
    (workspace, actor) => workspace.post.list(actor)),

  op("retry", "Try again", "Tries at once what failed: a message to another service, or a notice from one.", "write", { id: text("id from messages, or the name of a job that did not work") }, ["id"], keeper,
    (workspace, actor, input, options) => (options.preview ? { preview: true } : workspace.post.retry(actor, String(input.id))), { args: ["id"] }),

  op("hook_secret", "Secret of a hook", "Returns the secret with which the receiver of a hook checks Obanto-Signature.", "read", { hook: text("Name of the hook") }, ["hook"], owner,
    (workspace, _, input) => {
      if (!Object.hasOwn(workspace.blueprint.hooks ?? {}, String(input.hook))) fail("not_found", `There is no hook "${String(input.hook)}"`);
      return { hook: input.hook, secret: workspace.post.secretOf(String(input.hook)) };
    }, { mcp: false, args: ["hook"] }),

  op("purge", "Purge", "Removes a deleted record for good, its content in the journal included. Cannot be undone. For erasing personal data.", "danger",
    { collection, id, records: { type: "array", items: { type: "object" }, description: 'Up to 100 at once, of any collections, with one approval. Each is { "collection": "…", "id": "…" }' } }, [], keeper, (workspace, actor, input, options) => workspace.eraser.records(actor, input, options), { args: ["collection", "id"] }),

  op("save_member", "Save a member", "Adds a person or an AI, or changes their role or roles, also for a time only (terms). disabled stops them.", "write", {
    id: text("Lowercase letters, digits, - and _"), name: text("Display name"), role: text("Name of the role, in place of every one they have"), roles: strings("Several roles for someone who does several things or belongs to groups, the main one first. In place of every one they have"),
    terms: object('For roles that begin or end by themselves, such as {"support": {"from": "2027-01-10", "until": "2027-03-31"}}. Both days count as a whole; a time such as "2027-03-31 18:00" works too. What is left out stays, and null removes. For somebody who is away and comes back, a list: {"support": [{"until": "2027-05-31"}, {"from": "2027-09-01"}]}. Give the end when the role is given, if somebody only helps out for a while'),
    kind: { type: "string", enum: ["person", "agent"], description: "A person, or an AI or a program" }, disabled: flag("true stops all their keys"),
  }, ["id"], keeper, (workspace, actor, input, options) => workspace.saveMember(actor, input, options)),

  op("invite", "Invite a person", "Makes a link with which a person registers their device: once, within 3 days. For someone new, give name and role, or roles, too, and one approval adds and invites them. Only the owner who approves sees the link, and passes it on.", "write",
    { member: text("id of the member. For someone new, make one from their name: lowercase letters, digits, - and _"), name: text("Someone new: display name"), role: text("Someone new: name of the role"), roles: strings("Someone new: several roles, the main one first"), terms: object('Someone new: from when and until when a role holds, such as {"support": {"until": "2027-03-31"}}'), people: { type: "array", items: { type: "object" }, description: 'Up to 20 at once, with one approval. Each is { "member": "…", "name": "…", "role": "…" }, or with roles and terms, and gets their own link' } }, [], keeper, (workspace, actor, input, options) => workspace.invite(actor, input, options), { args: ["member"] }),

  op("issue_key", "Make a key", "Makes a key for a program. Only the owner who approves sees it, once. For people, use invite.", "write",
    { member: text("id of the member"), label: text("What it is for"), days: number("Days until it expires", 1) }, ["member"], keeper,
    (workspace, actor, input, options) => workspace.issueKey(actor, input, options)),

  op("revoke_key", "Stop a key", "Stops a key or a registered device at once.", "danger", { id: text("id of the key or device, from members") }, ["id"], keeper,
    (workspace, actor, input, options) => workspace.revokeKey(actor, input, options)),

  op("dump", "Export", "Returns the tables, 500 rows at a time, for moving.", "read", { table: text("Name of the table"), offset: number("next from the last answer"), reason: text("What it is for, in one line. Kept where the workspace takes down exports") }, [], owner,
    (workspace, actor, input) => workspace.dump(actor, input), { mcp: false, args: ["table"] }),

  op("load", "Import", "Puts what dump returned into an empty workspace. A large one goes in parts, in the order of the tables: nothing of it counts until the one with last is there.", "read", {
    tables: object("Names of tables and their rows"), run: text("A name made up for this move, the same with every part"), part: number("Which part this is, from 1. The first one takes away what is left of a move that broke off", 1), last: flag("true with the last part"),
  }, ["tables"], owner,
    (workspace, actor, input) => workspace.load(actor, input), { mcp: false }),
];

/** Gives actions in the blueprint the same shape as standard operations. Writing one is enough for it to appear at every entrance. */
function custom(workspace: Workspace, actor: Actor): Op[] {
  return Object.entries(workspace.blueprint.actions ?? {}).flatMap(([name, action]) => {
    const grants = workspace.runGrants(actor, name);
    if (!grants.length) return [];
    const own = askOf(grants);
    const fields = action.input ?? {};
    const asks = [own, action.ask].includes(true) ? "A person must approve it." : own || action.ask ? `A person must approve it when ${[own, action.ask].filter(Boolean).join(" or ")}.` : "";
    return [{
      name,
      title: action.label ?? name,
      description: [action.description ?? action.label ?? name, asks].filter(Boolean).join(" "),
      effect: action.steps.some((s) => s.delete) ? "danger" as const : "write" as const,
      ...(action.on ? { on: action.on } : {}),
      args: action.on && !workspace.blueprint.collections[action.on]?.single ? ["id"] : [],
      input: {
        ...(action.on ? { id: text(`id of the record in ${action.on}`), version } : {}),
        ...Object.fromEntries(Object.entries(fields).map(([n, f]) => [n, jsonSchema(f)])),
        ...WRITE,
        ...(keeper(workspace, actor) && !Object.hasOwn(fields, "as") ? TRY_AS : {}),
      },
      required: [...(action.on && !workspace.blueprint.collections[action.on]?.single ? ["id"] : []), ...Object.entries(fields).filter(([, f]) => f.required && f.default === undefined).map(([n]) => n)],
      open: () => true,
      mcp: true,
      run: (s: Workspace, a: Actor, { id: target, version: v, ...input }: Data, options: WriteOptions) =>
        s.run(a, { action: name, ...(target === undefined ? {} : { id: target }), ...(v === undefined ? {} : { version: v }), input }, options),
    }];
  });
}

export const available = (workspace: Workspace, actor: Actor): Op[] => [
  ...STANDARD.filter((o) => o.open(workspace, actor) && (!actor.outside || OUTSIDE.has(o.name)) && !(workspace.copy.about && REAL_ONLY.has(o.name))),
  ...custom(workspace, actor),
];

export const inputSchema = (o: Op): Schema => ({
  type: "object",
  properties: o.input,
  ...(o.required.length ? { required: o.required } : {}),
  additionalProperties: false,
});

const TYPES: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  boolean: (v) => typeof v === "boolean",
  integer: (v) => Number.isSafeInteger(v),
  number: (v) => typeof v === "number",
  array: Array.isArray,
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
};

/** Turns paths in an answer into URLs a person can open. */
export function linked(result: Data, base: string): Data {
  if (typeof result.change === "string" && result.state === "waiting" && !("youCanDecide" in result)) return { ...result, url: `${base}/ask/${result.change}` };
  // Only a path of ours. blueprint answers with a path too, such as roles.
  if (typeof result.path === "string" && result.path.startsWith("/")) {
    const { path, ...rest } = result;
    return { ...rest, url: base + path };
  }
  if (Array.isArray(result.people)) return { ...result, people: (result.people as Data[]).map((p) => linked(p, base)) };
  if (result.invite === true) {
    const { key, invite: _, ...rest } = result;
    return { ...rest, url: `${base}/join#${String(key)}`,
      ...(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]?/.test(base) ? { note: "This link opens only on this computer, while Obanto runs here. For someone on another device, put it online first, then invite them." } : {}) };
  }
  return result;
}

/** An answer that something waits for a person instead of being done. What changes tells of others is none. */
export const isAsked = (name: unknown, result: unknown) => name !== "changes" && typeof (result as Data | null)?.change === "string" && (result as Data).state === "waiting";

/** Whether this call waits until something is over. */
export const waits = (name: unknown, input: unknown) => name === "changes" && typeof (input as Data | null)?.change === "string" && Number((input as Data).wait) > 0;

/**
 * The same as call, except that changes with wait answers once the change is decided and has run.
 * It looks at one row inside the workspace, far lighter than an AI asking again and again.
 */
export async function callAndWait(workspace: Workspace, actor: Actor, name: string, input: unknown, viaMcp = false): Promise<unknown> {
  const until = Date.now() + Math.min(Number((input as Data | null)?.wait) || 0, WAIT_MAX) * 1000;
  let result = await workspace.stacks.reaching(() => call(workspace, actor, name, input, viaMcp));
  // Whoever begins to work hears that there is a trial beside this.
  if (name === "describe" && (input as Data | null)?.collection === undefined && (input as Data | null)?.as === undefined && workspace.trial.on) {
    const trial = await workspace.trial.glance(actor);
    if (trial) result = { ...(result as Data), trial };
  }
  if (!waits(name, input)) return result;
  const state = () => (result as Data).state;
  const open = () => state() === "waiting" || state() === "running";
  const places = actor.kind === "public" ? waiting.visitors : waiting.known;
  const count = places.get(workspace) ?? 0;
  if (!open() || count >= (actor.kind === "public" ? VISITORS : WAITERS)) return result;
  places.set(workspace, count + 1);
  try {
    while (open() && Date.now() < until) {
      const left = Math.max(0, until - Date.now());
      // An import may need this very process to go on.
      await Promise.race([new Promise((r) => setTimeout(r, Math.min(state() === "running" ? 300 : 1000, left))), ...(state() === "running" ? [runImports(workspace, left)] : [])]);
      result = await workspace.stacks.reaching(() => call(workspace, actor, name, input, viaMcp));
    }
    return state() === "running" ? { ...(result as Data), message: STILL } : result;
  } finally {
    places.set(workspace, places.get(workspace)! - 1);
  }
}

/** Taking back an import takes a while. Everything else is over already. */
const soon = (workspace: Workspace, actor: Actor, result: Data) => (result.state === "running" ? finished(workspace, actor, result, PATIENCE) : result);

export const deeper = (value: unknown, levels: number): boolean =>
  value !== null && typeof value === "object" && (levels === 0 || Object.values(value).some((v) => deeper(v, levels - 1)));

/** How a value differs from its schema, or null. These are the only words of JSON Schema the table uses. */
function unlike(schema: Schema, value: unknown): string | null {
  if (!TYPES[String(schema.type)]?.(value)) return `must be ${String(schema.type)}`;
  if (typeof schema.minimum === "number" && (value as number) < schema.minimum) return `must be ${schema.minimum} or more`;
  if (typeof schema.minProperties === "number" && Object.keys(value as Data).length < schema.minProperties) return "is empty";
  const each = (schema.items ?? schema.additionalProperties) as Schema | undefined;
  const wrong = each && Object.values(value as Data).map((v) => unlike(each, v)).find(Boolean);
  return wrong ? `every value ${wrong}` : null;
}

/** Where a collection has one record only, the id may be left out. Here it is put in, so that everything after knows the record. */
function named(workspace: Workspace, actor: Actor, found: Op, input: Data): Data {
  if (input.id !== undefined || byValue(found, input) || input.ids !== undefined || input.records !== undefined || !(ONE.has(found.name) || found.on)) return input;
  const collection = found.on ?? (typeof input.collection === "string" ? input.collection : "");
  // Whoever has nothing to do with a collection does not hear whether it is there.
  if (!found.on && !(["read", "create", "update", "delete"] as const).some((v) => workspace.grants(actor, collection, v).length)) return input;
  const id = workspace.only(collection);
  if (id === null) return fail("not_found", `There is no record in ${collection} yet`, "Make the one there will be with create.");
  return id === undefined ? input : { ...input, id };
}
/** The standard operations on one record of a collection, and whether they always are. Their schema does not require the id, because of collections with one record. */
const ONE = new Map([["get", true], ["history", true], ["restore", true], ["update", false], ["delete", false]]);

/** Whether get is asked for the record with a value instead of an id. */
const byValue = (found: Op, input: Data) => found.name === "get" && (input.field !== undefined || input.value !== undefined);

function assertInput(found: Op, input: Data) {
  const problems: { field: string; message: string }[] = [];
  const standard = STANDARD.includes(found);
  for (const [key, value] of Object.entries(input)) {
    const schema = Object.hasOwn(found.input, key) ? found.input[key]! : undefined;
    if (!schema) problems.push({ field: key, message: `there is no such argument (you can use: ${Object.keys(found.input).join(", ")})` });
    // The workspace checks the input of blueprint actions by field type. Only the common arguments are checked here.
    else if (standard || key in WRITE || key === "id" || key === "version") {
      const wrong = unlike(schema, value);
      if (wrong) problems.push({ field: key, message: wrong });
    }
  }
  for (const key of ONE.get(found.name) && !byValue(found, input) ? ["collection", "id", ...found.required.slice(1)] : found.required) if (input[key] === undefined && (standard || key === "id")) problems.push({ field: key, message: "is required" });
  if (problems.length)
    fail("invalid", `The input of ${found.name} is not right (${problems.map((p) => `${p.field}: ${p.message}`).join(" / ")})`, undefined, problems);
}

/** What shows records or adds them up. */
const FIGURES = new Set(["find", "get", "summarize"]);

/** Every entrance comes through here. triedBy is whoever tries this in the place of actor. Checks that the caller sees the operation and the shape of the input, then hands it to the workspace. */
export function call(workspace: Workspace, actor: Actor, name: string, input: unknown, viaMcp = false, triedBy?: Actor): unknown {
  if (actor.kind !== "public") return carryOut(workspace, actor, name, input, viaMcp, triedBy);
  try {
    return carryOut(workspace, actor, name, input, viaMcp, triedBy);
  } catch (e) {
    // A visitor hears the message somebody wrote for them, not the condition behind it, which names fields nobody showed them.
    if (e instanceof ObantoError && ["refused", "conflict", "forbidden"].includes(e.code)) throw new ObantoError(e.code, e.message, undefined, undefined, e.say);
    throw e;
  }
}

/** What was called otherwise until 0.21.0, for whoever still knows the old name. */
const GONE: Record<string, string> = {
  asks: "changes with state: waiting lists what waits for a person. change: its id returns one, and wait: 45 waits for the answer.",
  prepared: "changes with state: prepared lists them. change: its id returns one with its steps.",
  import_status: "changes with change: the id, and wait: 45, says how it goes and how it ends.",
  journal: "changes with state: done, and collection, id or by, lists what was done.",
};

function carryOut(workspace: Workspace, actor: Actor, name: string, sent: unknown, viaMcp: boolean, triedBy?: Actor): unknown {
  const all = available(workspace, actor).filter((o) => o.mcp || !viaMcp);
  const found = all.find((o) => o.name === name);
  if (!found) {
    if (actor.kind === "public") return fail("unauthorized", "This operation needs a key", "Add Authorization: Bearer <key>.");
    if (workspace.copy.about && REAL_ONLY.has(name)) return fail("refused", `${name} does not work in the copy of a trial`, "Keys, files, and what goes to others belong to the real workspace.");
    // The operations of Obanto are no secret. What the workspace adds is.
    if (STANDARD.some((o) => o.name === name) && keeper(workspace, actor) && !Object.keys(workspace.blueprint.collections).length)
      return fail("refused", `${name} needs a collection, and there is none yet`, "Make one with apply first. The guide start shows how.");
    if ((name === "in_trial" || name === "end_trial") && !workspace.trial.on) return fail("not_found", "There is no trial", "start_trial makes a copy to work in.");
    if (STANDARD.some((o) => o.name === name)) return fail("forbidden", `Your role cannot use ${name} here`, `You can use: ${all.map((o) => o.name).join(", ")}`);
    if (Object.hasOwn(GONE, name)) return fail("not_found", `${name} is now changes`, GONE[name]);
    return fail("not_found", `There is no operation "${name}"`, `You can use: ${all.map((o) => o.name).join(", ")}`);
  }
  if (!TYPES.object!(sent)) return fail("invalid", "The input must be an object");
  const input = named(workspace, actor, found, sent as Data);
  if (deeper(input, DEEP)) return fail("invalid", `The input is nested more than ${DEEP} levels deep`);
  assertInput(found, input as Data);
  if ((input as Data).as !== undefined && (AS_OTHERS.has(name) || found.input.as === TRY_AS.as)) {
    // Only for those who can read everything anyway, so nobody sees more than before.
    const { as, ...own } = input as Data;
    if (!keeper(workspace, actor)) return fail("forbidden", "Only the owner and banto can look as someone else");
    const other = as === "public" ? PUBLIC : workspace.people.member(String(as)) ?? fail("not_found", `There is no member "${String(as)}"`, "members lists them; one that is disabled can see nothing. For visitors, use public.");
    if (!available(workspace, other).some((o) => o.name === name)) return fail("forbidden", `${as === "public" ? "Visitors" : String(as)} cannot use ${name}`, "What they may use is in describe with the same as.");
    const seenAs = { id: other.id, role: other.role, ...(other.roles ? { roles: other.roles } : {}) };
    // Whoever looks as somebody else is the one who reads.
    if (found.effect === "read") return workspace.reads.during(actor, false, () => ({ ...(call(workspace, other, name, own) as Data), seenAs }));
    return workspace.reads.during(actor, false, () => ({ ...(call(workspace, other, name, { ...own, preview: true }, viaMcp, actor) as Data), seenAs, message: "Only tried. Nothing was saved." }));
  }
  const { reason, requestId, preview, ...rest } = input as Data;
  if (found.effect === "read") {
    const late = FIGURES.has(name) && actor.kind !== "public" ? workspace.jobs.overdue() : [];
    const result = workspace.reads.during(actor, false, () => found.run(workspace, actor, input as Data, {}));
    return late.length ? { ...(result as Data), overdue: `Scheduled work that was due has not run yet${keeper(workspace, actor) ? ` (${late.join(", ")})` : ""}, so this may still change. Ask again in a moment.` } : result;
  }
  if (typeof reason === "string" && reason.length > 500) return fail("invalid", "reason can have at most 500 characters");
  if (requestId !== undefined && !/^[\w.:-]{1,128}$/.test(requestId as string)) return fail("invalid", "requestId uses letters, digits and . _ : -, up to 128 characters");
  return workspace.reads.during(actor, !preview, () => found.run(workspace, actor, rest, {
    ...(reason ? { reason: (reason as string).replace(/\s+/g, " ").trim() } : {}),
    ...(requestId ? { requestId: requestId as string } : {}),
    ...(preview ? { preview: true } : {}),
    ...(triedBy ? { triedBy } : {}),
  }));
}
