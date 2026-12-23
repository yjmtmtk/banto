import { describe } from "./describe.ts";
import { fail } from "./errors.ts";
import { jsonSchema } from "./fields.ts";
import { GUIDE, GUIDES } from "./assets.gen.ts";
import { openapi } from "./openapi.ts";
import { active } from "./plugin.ts";
import { PUBLIC, type Shop, type WriteOptions } from "./shop.ts";
import type { Actor, Data } from "./types.ts";

type Schema = Record<string, unknown>;
export interface Op {
  name: string;
  title: string;
  description: string;
  effect: "read" | "write" | "danger";
  /** Arguments the CLI takes in order, without names. */
  args: string[];
  input: Record<string, Schema>;
  required: string[];
  /** Whether this caller sees it. An operation out of sight cannot be called, even by name. */
  open: (shop: Shop, actor: Actor) => boolean;
  /** Whether AIs get it as a tool. Not what only a person decides, nor what returns a key. */
  mcp: boolean;
  run: (shop: Shop, actor: Actor, input: Data, options: WriteOptions) => unknown;
}

const text = (description: string): Schema => ({ type: "string", description });
const flag = (description: string): Schema => ({ type: "boolean", description });
const number = (description: string): Schema => ({ type: "integer", description });
const object = (description: string): Schema => ({ type: "object", description });
const strings = (description: string): Schema => ({ type: "array", items: { type: "string" }, description });

/** Many AI clients give up after 60 seconds without an answer. Return before that. */
export const WAIT_MAX = 45;
/** How many may wait at once in one shop. Beyond that, the current state comes back at once. */
const WAITERS = 20;
const waiting = new WeakMap<Shop, number>();

const WRITE: Record<string, Schema> = {
  reason: text("Why, in one line. Kept in the journal"),
  requestId: text("A mark for this call, so that sending it again does not run it twice"),
  preview: flag("true returns what would change without changing it"),
};
/** What may also be asked with GET, because it changes nothing and shows no secret. */
export const SAFE = new Set(["describe", "openapi", "find", "get", "summarize", "asks", "journal", "blueprint", "members", "messages", "file_link", "files", "history", "prepared"]);
const collection = text("Name of the collection");
const id = text("id of the record");
const version = number("The version you read. If it has changed since, you get conflict");
const WHERE = "A condition, such as state == 'open' and total >= 1000";

const keeper = (shop: Shop, actor: Actor) => ["owner", "banto"].includes(actor.role);
const checkers = (shop: Shop) => active(shop.plugins, shop.blueprint).filter(({ plugin }) => plugin.inspect);
const owner = (_: Shop, actor: Actor) => actor.role === "owner" && actor.kind === "person";
const verb = (...verbs: ("read" | "create" | "update" | "delete")[]) => (shop: Shop, actor: Actor) =>
  Object.keys(shop.blueprint.collections).some((c) => verbs.some((v) => shop.grant(actor, c, v)));
const has = (flagName: "journal" | "undo") => (shop: Shop, actor: Actor) =>
  keeper(shop, actor) || shop.role(actor)?.[flagName] === true;

function op(
  name: string, title: string, description: string, effect: Op["effect"],
  input: Record<string, Schema>, required: string[], open: Op["open"], run: Op["run"], more: Partial<Op> = {},
): Op {
  return {
    name, title, description, effect, required, open, run,
    input: effect === "read" ? input : { ...input, ...WRITE },
    args: required, mcp: true, ...more,
  };
}

/** Whether they write at all, directly or through actions. */
const writes = (shop: Shop, actor: Actor) => actor.kind !== "public" && (verb("create", "update", "delete")(shop, actor) || Object.keys(shop.blueprint.actions ?? {}).some((a) => shop.runGrant(actor, a)));

/** Reads one change of prepare the way the operation itself would. */
function planned(shop: Shop, actor: Actor, change: Data, i: number): Data {
  const { op: name, ...input } = change;
  const found = [...STANDARD.filter((o) => ["create", "update", "delete"].includes(o.name) && o.open(shop, actor)), ...custom(shop, actor)].find((o) => o.name === name);
  if (!found) return fail("invalid", `Change ${i + 1}: op must be create, update, delete or an action you can run`);
  for (const key of Object.keys(WRITE)) if (key in input) fail("invalid", `Change ${i + 1}: ${key} goes with prepare, not with one change`);
  assertInput(found, input);
  if ((name === "update" || name === "delete") && typeof input.id !== "string") fail("invalid", `Change ${i + 1}: ${name} needs one id here`);
  if (name === "update" && !input.data) fail("invalid", `Change ${i + 1}: data is required`);
  if (STANDARD.includes(found)) return { op: name, input };
  const { id, version, ...given } = input;
  return { op: `run.${name}`, input: { ...(id === undefined ? {} : { id }), ...(version === undefined ? {} : { version }), input: given } };
}

function previewLink(shop: Shop, actor: Actor, input: Data): Data {
  if (input.path !== undefined && !/^\/(?![/\\])/.test(String(input.path))) fail("invalid", "path starts with /");
  const { look, until } = shop.lookLink(actor, input);
  const end = { until, message: "Give this link to the person. Whoever has it can open it, so it is only for those who may see it. It ends with the release." };
  if (look.list) return { path: `/preview/${look.token}`, shows: "every change, before and after", ...end };
  const pages = active(shop.plugins, shop.blueprint).filter(({ plugin }) => plugin.fetch);
  const visit = (op: string, given: Data) => call(shop, PUBLIC, op, given) as Data;
  const found = shop.inside(look, (records) => records.flatMap(({ collection, id }) => pages.flatMap(({ plugin, config }) => {
    const at = plugin.page?.({ config, blueprint: shop.blueprint, visit }, collection, id);
    return at === undefined ? [] : [{ collection, id, at }];
  })));
  const path = (input.path as string | undefined) ?? found.find((f) => f.at)?.at;
  if (!path && look.set && !pages.length) return previewLink(shop, actor, { ...input, changes: true });
  const hidden = found.filter((f) => f.at === null).map(({ collection, id }) => ({ collection, id }));
  return {
    path: `/preview/${look.token}${path ?? "/"}`, at: look.at.toISOString(), ...end,
    ...(hidden.length ? { hidden, note: "Visitors will not see the records in hidden, even after the release. If they should, prepare what is missing too, such as the action that publishes them." } : {}),
  };
}

function guide(shop: Shop, name?: string): string {
  if (name === undefined) {
    const list = shop.plugins.map((p) => `- \`${p.name}\`: ${p.summary}`).join("\n");
    return list ? `${GUIDE}\n### Plugins you can use\n\n${list}\n\nTo read how to use one, pass \`{ "plugin": "name" }\` to \`blueprint\`.\n` : GUIDE;
  }
  return shop.plugins.find((p) => p.name === name)?.guide ?? fail("not_found", `The plugin "${name}" is not installed`, `You can use: ${shop.plugins.map((p) => p.name).join(", ") || "none"}`);
}

/** The standard operations. HTTP, MCP and the CLI all work from this table alone. */
export const STANDARD: Op[] = [
  op("guide", "How to do larger work", "Returns a short guide for one kind of work: setting up a shop, bringing records in, looking after a shop, using it from a program, or a plugin such as a website. Without topic, lists them.", "read",
    { topic: text("Name of the guide") }, [], (_, actor) => actor.kind !== "public", (shop, _, input) => {
      const topics: Record<string, string> = { ...GUIDES, blueprint: GUIDE, ...Object.fromEntries(shop.plugins.map((p) => [p.name, p.guide])) };
      if (input.topic === undefined) return { topics: Object.fromEntries(Object.entries(topics).map(([name, body]) => [name, /^# (?:Plugin: )?(.+)/.exec(body)?.[1] ?? name])) };
      const topic = String(input.topic);
      return { guide: Object.hasOwn(topics, topic) ? topics[topic] : fail("not_found", `There is no guide "${topic}"`, `You can use: ${Object.keys(topics).join(", ")}`) };
    }, { args: ["topic"] }),

  op("describe", "What this shop can do", "Returns your role, the collections and fields you can use, and the actions you can run. Call it first.", "read",
    { collection: text("Only this collection, in detail") }, [], () => true,
    (shop, actor, input) => describe(shop, actor, input.collection as string | undefined), { args: ["collection"] }),

  op("openapi", "OpenAPI", "Returns this shop as an OpenAPI 3.1 description: the collections, actions and files you may use. For writing a program.", "read", {}, [], () => true,
    (shop, actor) => openapi(shop, actor, available(shop, actor), SAFE), { mcp: false }),

  op("find", "Find", "Returns the records that match. For more, pass next as cursor.", "read", {
    collection, where: text(WHERE), search: text("Words to look for in text fields"),
    sort: text("Order. - means descending, such as -createdAt,name"), limit: number("How many. 50 unless set, 500 at most"),
    cursor: text("next from the last answer"), expand: strings("References to return as records instead of ids"), html: flag("Return Markdown fields as HTML"),
  }, ["collection"], verb("read"), (shop, actor, input) => shop.find(actor, input)),

  op("get", "Read one record", "Returns one record.", "read",
    { collection, id, expand: strings("References to return as records instead of ids"), html: flag("Return Markdown fields as HTML") },
    ["collection", "id"], verb("read"), (shop, actor, input) => shop.get(actor, input)),

  op("summarize", "Summarize", "Returns counts, sums, averages and the like, by group. Use this instead of reading records and adding them up.", "read", {
    collection, where: text(WHERE), group: strings("What to group by, such as [\"category\", \"month(soldAt)\", \"product.name\"]"),
    measures: object('Names and measures, such as {"sales": "sum(price * qty)", "orders": "count()"}'), sort: text("Order, by a group or a measure. - means descending"),
  }, ["collection"], verb("read"), (shop, actor, input) => shop.summarize(actor, input)),

  op("create", "Create", "Creates records: one with data, up to 500 with records (all of them or none).", "write",
    { collection, data: object("Fields and values"), records: { type: "array", items: { type: "object" }, description: "A list of fields and values" } },
    ["collection"], verb("create"), (shop, actor, input, options) => shop.create(actor, input, options)),

  op("update", "Update", "Changes only the fields you send. null empties a field. One record with id and data, or up to 500 with records (all of them or none).", "write",
    { collection, id, version, data: object("Fields to change and their values"), records: { type: "array", items: { type: "object" }, description: 'Each is { "id": "…", "data": {…} }' } }, ["collection"], verb("update"),
    (shop, actor, input, options) => shop.update(actor, input, options), { args: ["collection", "id"] }),

  op("delete", "Delete", "Deletes a record, or up to 500 with ids (all of them or none). undo brings them back.", "danger",
    { collection, id, version, ids: { type: "array", items: { type: "string" }, description: "Ids of several records" } }, ["collection"],
    verb("delete"), (shop, actor, input, options) => shop.delete(actor, input, options), { args: ["collection", "id"] }),

  op("asks", "See requests", "Returns the requests waiting for a person, and how they ended. state is waiting, approved, declined, failed or all. With id and wait, waits for the person and returns as soon as they decide.", "read",
    { id: text("id of the request"), state: text("State. waiting unless set"), wait: number(`Seconds to wait for the request in id. ${WAIT_MAX} at most`) }, [], () => true,
    (shop, actor, input) => shop.asks(actor, input), { args: ["id"] }),

  op("decide", "Decide a request", "Approves or declines a request. Only a person can.", "read",
    { id: text("id of the request"), approve: flag("true approves, false declines"), note: text("A note") }, ["id", "approve"],
    (shop, actor) => actor.kind === "person" && (actor.role === "owner" || !!shop.role(actor)?.approve),
    (shop, actor, input) => shop.decide(actor, input), { mcp: false, args: ["id"] }),

  op("end_session", "Stop confirming in the conversation", "Ends the time in which confirmations can be answered in the conversation. The next one needs the person's device. Use it when they ask to lock or close it.", "write",
    {}, [], (_, actor) => actor.kind !== "public", (shop, actor, _, options) => (options.preview ? { preview: true } : shop.endSession(actor))),

  op("file_link", "Show a file to a person", "Makes a link to a file that a person can open in a browser for 15 minutes, or 4 hours for video and sound.", "read", { id: text("id of the file") }, ["id"],
    (_, actor) => actor.kind !== "public", (shop, actor, input) => shop.fileLink(actor, String(input.id))),

  op("upload_link", "Let a person send files", "Makes a link to a page where a person chooses files on their phone or computer, of any size. For when a file cannot come through the conversation. Good for 24 hours.", "read", {}, [],
    (shop, actor) => actor.kind !== "public" && shop.canUpload(actor), (shop, actor) => shop.uploadLink(actor)),

  op("files", "See files", "Returns stored files, newest first, where each is used, when an unused one will be deleted, and how much space all take. Those who do not run the shop see what they sent.", "read",
    { unused: flag("true returns only files that nothing uses"), largest: flag("true puts the largest first"), limit: number("How many. 20 if left out"), before: text("next from the last answer") }, [],
    (shop, actor) => actor.kind !== "public" && shop.canUpload(actor), (shop, actor, input) => shop.files(actor, input)),

  op("delete_file", "Delete a file for good", "Deletes the content of a file at once, also from earlier versions of records. Cannot be undone. A record that uses it goes on without it. For files sent by mistake. An unused file needs no deleting, because it goes by itself.", "danger",
    { id: text("id of the file") }, ["id"], (shop, actor) => actor.kind !== "public" && shop.canUpload(actor), (shop, actor, input, options) => shop.deleteFile(actor, input, options), { args: ["id"] }),

  op("journal", "Read the journal", "Returns who changed what, when and why, newest first.", "read", {
    collection, id, tx: text("id of the transaction"), by: text("id of the member"), before: number("next from the last answer"), limit: number("How many. 50 unless set"),
  }, [], has("journal"), (shop, actor, input) => shop.journal(actor, input), { args: ["collection", "id"] }),

  op("history", "See the versions of a record", "Returns who changed one record, when and what, newest first. With version, returns the record as it was then. With version and compare, returns only what differs between the two.", "read", {
    collection, id, version: number("Return this version"), compare: number("Compare version with this one. 0 is the current one"), before: number("next from the last answer"), limit: number("How many. 20 unless set"),
  }, ["collection", "id"], verb("update"), (shop, actor, input) => shop.history(actor, input)),

  op("restore", "Go back to an earlier version", "Puts one record back to an earlier version, even when it changed several times since. It becomes a new version, so nothing is lost and undo works. States and other locked fields stay as they are now.", "write",
    { collection, id, version: number("The version to go back to, from history") }, ["collection", "id", "version"], verb("update"), (shop, actor, input, options) => shop.restore(actor, input, options)),

  op("prepare", "Prepare changes for later", "Puts changes aside without doing them: the next version of a page, new prices, new terms. Everyone keeps seeing the current state until release does them all at once. The changes are tried right away, and problems come back.", "write", {
    id: text("id of prepared changes, to add to them. Left out, starts new ones"), name: text("What they are for, such as Spring prices"),
    changes: { type: "array", items: { type: "object" }, description: 'Each is an operation with its input: { "op": "update", "collection": "…", "id": "…", "data": {…} }. op is create, update, delete, or an action of this shop. The id of a create comes back, and later changes can use it. Sending a field again replaces it' },
    drop: { type: "array", items: { type: "integer" }, description: "Numbers (n) of changes to take out" }, discard: flag("true throws all of them away"),
  }, [], writes, (shop, actor, input, options) => shop.prepare(actor, input.changes ? { ...input, changes: (input.changes as Data[]).map((c, i) => planned(shop, actor, c, i)) } : input, options)),

  op("prepared", "See prepared changes", "Returns the changes that wait for their release. With id, returns each change, whether a person must approve, and what stands in the way.", "read",
    { id: text("id of the prepared changes") }, [], writes, (shop, actor, input) => shop.prepared(actor, input), { args: ["id"] }),

  op("preview_link", "Show how it will look", "Makes a link where a person sees the shop as a visitor will after prepared changes, at a time, or both. Only whoever has the link sees it. Forms work there, but nothing is kept. Without a page to show, or with changes: true, the link compares before and after.", "read", {
    id: text("id of the prepared changes"), at: text("The time to look at. Left out, the planned time, or now"), path: text("The page to open. Left out, the page of the first change"),
    changes: flag("true shows a comparison of every change instead of the page"), days: number("How long the link works. 7 unless set, 30 at most"),
  }, [], writes, previewLink, { args: ["id"] }),

  op("release", "Release prepared changes", "Does all prepared changes in one go, now or at a time. The usual rules, permissions and approvals apply. If someone changed the same field meanwhile, you get conflict. undo takes the release back and the changes are prepared again.", "write", {
    id: text("id of the prepared changes"), at: text("When, such as 2027-04-01T00:00. Left out, now"), cancel: flag("true takes back the planned time"),
  }, ["id"], writes, (shop, actor, input, options) => shop.release(actor, input, options)),

  op("catch_up", "See what others did", "Returns what other AIs and people changed since this connection last looked, what was decided about its requests, open notes, and work that is taken. The shop remembers the place. describe includes the same at the start.", "read",
    {}, [], (_, actor) => actor.kind !== "public", (shop, actor) => shop.catchUp(actor)),

  op("note", "Leave a note or take work", "For working with other AIs. text leaves a note for whoever works here next, about a record or in general. take marks a record or a note as yours for a while, so that no other AI changes it. done closes it. Whoever can read the record can read its notes; a note without a record goes to your role and to those who run the shop.", "write", {
    text: text("What is done, what is left, what to watch for. 600 characters at most"), collection, id, note: text("id of an open note, to take, change or close it"),
    take: text("How long you need, such as 30m. 8h at most. 0m lets go"), done: flag("true when the work is finished"), over: flag("true takes it over from another AI. Only when a person tells you to"),
  }, [], (_, actor) => actor.kind !== "public", (shop, actor, input, options) => shop.note(actor, input, options), { args: ["text"] }),

  op("undo", "Undo", "Reverses one whole transaction. If something changed since, you get conflict.", "danger",
    { tx: text("id of the transaction (tx_…)") }, ["tx"], has("undo"), (shop, actor, input, options) => shop.undo(actor, input, options)),

  op("blueprint", "Read the blueprint", "Returns the blueprint of the shop. With guide: true, returns how to write one. Read that once before writing.", "read",
    { path: text("Only this part, such as roles, actions.book or plugins.site"), revision: number("An earlier revision"), guide: flag("Return the guide"), plugin: text("With guide, return the guide of this plugin") }, [], keeper,
    (shop, actor, input) => (input.guide || input.plugin ? { guide: guide(shop, input.plugin as string | undefined) } : shop.readBlueprint(actor, input))),

  op("plan", "Try a change to the blueprint", "Returns what would change, what it does to existing records, and whether a person must approve. Changes nothing.", "read", {
    blueprint: object("The whole blueprint"), patch: object("What to change in the current blueprint. null removes"),
    rename: object('Fields to rename, such as {"customers.tel": "phone"}'), revision: number("The revision to go back to"),
  }, [], keeper, (shop, actor, input) => shop.plan(actor, input)),

  op("apply", "Change the blueprint", "Changes the blueprint. Usually send only what changes, in patch. Values of a removed field are kept and come back with it.", "write", {
    blueprint: object("The whole blueprint"), patch: object("What to change in the current blueprint. null removes"),
    rename: object('Fields to rename, such as {"customers.tel": "phone"}'), revision: number("The revision to go back to"),
    baseRevision: number("The revision you read. If it has changed since, you get conflict"),
  }, [], keeper, (shop, actor, input, options) => shop.apply(actor, input, options)),

  op("check", "Check what was made outside", "Checks something made outside the shop that uses a plugin, such as the HTML of another website that shows records with banto.js. Says what does not fit this shop. Changes nothing.", "read", {
    text: text("The content, such as the HTML of a page"), plugin: text("Name of the plugin. Only needed when several can check"),
  }, ["text"], (shop, actor) => keeper(shop, actor) && checkers(shop).length > 0, (shop, _, input) => {
    const all = checkers(shop).filter(({ plugin }) => input.plugin === undefined || plugin.name === input.plugin);
    if (all.length !== 1) fail("invalid", `plugin must be one of ${checkers(shop).map(({ plugin }) => plugin.name).join(", ")}`);
    const problems = all[0]!.plugin.inspect!(all[0]!.config, shop.blueprint, String(input.text));
    return { ok: !problems.length, problems };
  }, { args: ["text"] }),

  op("members", "See the members", "Returns the people and AIs, their roles, and when their keys expire. Never the keys themselves.", "read", {}, [], keeper,
    (shop, actor) => shop.members(actor)),

  op("messages", "See outgoing messages", "Returns messages waiting to be sent, and those that failed.", "read", {}, [], keeper,
    (shop, actor) => shop.messages(actor)),

  op("hook_secret", "Secret of a hook", "Returns the secret with which the receiver of a hook checks Banto-Signature.", "read", { hook: text("Name of the hook") }, ["hook"], owner,
    (shop, _, input) => {
      if (!Object.hasOwn(shop.blueprint.hooks ?? {}, String(input.hook))) fail("not_found", `There is no hook "${String(input.hook)}"`);
      return { hook: input.hook, secret: shop.secretOf(String(input.hook)) };
    }, { mcp: false, args: ["hook"] }),

  op("purge", "Purge", "Removes a deleted record for good, its content in the journal included. Cannot be undone. For erasing personal data.", "danger",
    { collection, id }, ["collection", "id"], keeper, (shop, actor, input, options) => shop.purge(actor, input, options)),

  op("save_member", "Save a member", "Adds a person or an AI, or changes their role. disabled stops them.", "write", {
    id: text("Lowercase letters, digits, - and _"), name: text("Display name"), role: text("Name of the role"),
    kind: { type: "string", enum: ["person", "agent"], description: "A person, or an AI or a program" }, disabled: flag("true stops all their keys"),
  }, ["id"], keeper, (shop, actor, input, options) => shop.saveMember(actor, input, options)),

  op("invite", "Invite a person", "Makes a link with which a person registers their device: once, within 3 days. For someone new, give name and role too, and one approval adds and invites them. Only the owner who approves sees the link, and passes it on.", "write",
    { member: text("id of the member. For someone new, make one from their name: lowercase letters, digits, - and _"), name: text("Someone new: display name"), role: text("Someone new: name of the role") }, ["member"], keeper, (shop, actor, input, options) => shop.invite(actor, input, options), { args: ["member"] }),

  op("issue_key", "Make a key", "Makes a key for a program. Only the owner who approves sees it, once. For people, use invite.", "write",
    { member: text("id of the member"), label: text("What it is for"), days: number("Days until it expires") }, ["member"], keeper,
    (shop, actor, input, options) => shop.issueKey(actor, input, options)),

  op("revoke_key", "Stop a key", "Stops a key or a registered device at once.", "danger", { id: text("id of the key or device, from members") }, ["id"], keeper,
    (shop, actor, input, options) => shop.revokeKey(actor, input, options)),

  op("dump", "Export", "Returns the tables, 500 rows at a time, for moving.", "read", { table: text("Name of the table"), offset: number("next from the last answer") }, [], owner,
    (shop, actor, input) => shop.dump(actor, input), { mcp: false, args: ["table"] }),

  op("load", "Import", "Puts what dump returned into an empty shop.", "read", { tables: object("Names of tables and their rows") }, ["tables"], owner,
    (shop, actor, input) => shop.load(actor, input), { mcp: false }),
];

/** Gives actions in the blueprint the same shape as standard operations. Writing one is enough for it to appear at every entrance. */
function custom(shop: Shop, actor: Actor): Op[] {
  return Object.entries(shop.blueprint.actions ?? {}).flatMap(([name, action]) => {
    const grant = shop.runGrant(actor, name);
    if (!grant) return [];
    const fields = action.input ?? {};
    const asks = [grant.ask, action.ask].includes(true) ? "A person must approve it." : grant.ask || action.ask ? `A person must approve it when ${[grant.ask, action.ask].filter(Boolean).join(" or ")}.` : "";
    return [{
      name,
      title: action.label ?? name,
      description: [action.description ?? action.label ?? name, asks].filter(Boolean).join(" "),
      effect: action.steps.some((s) => s.delete) ? "danger" as const : "write" as const,
      args: action.on ? ["id"] : [],
      input: {
        ...(action.on ? { id: text(`id of the record in ${action.on}`), version } : {}),
        ...Object.fromEntries(Object.entries(fields).map(([n, f]) => [n, jsonSchema(f)])),
        ...WRITE,
      },
      required: [...(action.on ? ["id"] : []), ...Object.entries(fields).filter(([, f]) => f.required && f.default === undefined).map(([n]) => n)],
      open: () => true,
      mcp: true,
      run: (s: Shop, a: Actor, { id: target, version: v, ...input }: Data, options: WriteOptions) =>
        s.run(a, { action: name, ...(target === undefined ? {} : { id: target }), ...(v === undefined ? {} : { version: v }), input }, options),
    }];
  });
}

export const available = (shop: Shop, actor: Actor): Op[] => [
  ...STANDARD.filter((o) => o.open(shop, actor)),
  ...custom(shop, actor),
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
  const asked = result.asked as Data | undefined;
  if (asked) return { ...result, asked: { ...asked, url: `${base}/ask/${String(asked.id)}` } };
  if (typeof result.path === "string") {
    const { path, ...rest } = result;
    return { ...rest, url: base + path };
  }
  if (result.invite === true) {
    const { key, invite: _, ...rest } = result;
    return { ...rest, url: `${base}/join#${String(key)}`,
      ...(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]?/.test(base) ? { note: "This link opens only on this computer, while Banto runs here. For someone on another device, put it online first, then invite them." } : {}) };
  }
  return result;
}

/** Whether this call waits for a person. */
export const waits = (name: unknown, input: unknown) => name === "asks" && Number((input as Data | null)?.wait) > 0;

/**
 * The same as call, except that asks with wait answers once it is decided.
 * It looks at one row inside the shop, far lighter than an AI asking again and again.
 */
export async function callAndWait(shop: Shop, actor: Actor, name: string, input: unknown, viaMcp = false): Promise<unknown> {
  const until = Date.now() + Math.min(Number((input as Data | null)?.wait) || 0, WAIT_MAX) * 1000;
  let result = call(shop, actor, name, input, viaMcp);
  const open = () => (input as Data).id !== undefined && (result as { asks: { state: string }[] }).asks[0]?.state === "waiting";
  const count = waiting.get(shop) ?? 0;
  if (!waits(name, input) || !open() || count >= WAITERS) return result;
  waiting.set(shop, count + 1);
  try {
    while (open() && Date.now() < until) {
      await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(0, until - Date.now()))));
      result = call(shop, actor, name, input, viaMcp);
    }
    return result;
  } finally {
    waiting.set(shop, waiting.get(shop)! - 1);
  }
}

function assertInput(found: Op, input: Data) {
  const problems: { field: string; message: string }[] = [];
  const standard = STANDARD.includes(found);
  for (const [key, value] of Object.entries(input)) {
    const schema = Object.hasOwn(found.input, key) ? found.input[key]! : undefined;
    if (!schema) problems.push({ field: key, message: `there is no such argument (you can use: ${Object.keys(found.input).join(", ")})` });
    // The shop checks the input of blueprint actions by field type. Only the common arguments are checked here.
    else if ((standard || key in WRITE || key === "id" || key === "version") && !TYPES[String(schema.type)]?.(value))
      problems.push({ field: key, message: `must be ${String(schema.type)}` });
    else if (schema.items && standard && (value as unknown[]).some((v) => !TYPES[(schema.items as Schema).type as string]!(v)))
      problems.push({ field: key, message: `must be an array of ${(schema.items as Schema).type as string}` });
  }
  for (const key of found.required) if (input[key] === undefined && (standard || key === "id")) problems.push({ field: key, message: "is required" });
  if (problems.length)
    fail("invalid", `The input of ${found.name} is not right (${problems.map((p) => `${p.field}: ${p.message}`).join(" / ")})`, undefined, problems);
}

/** Every entrance comes through here. Checks that the caller sees the operation and the shape of the input, then hands it to the shop. */
export function call(shop: Shop, actor: Actor, name: string, input: unknown, viaMcp = false): unknown {
  const all = available(shop, actor).filter((o) => o.mcp || !viaMcp);
  const found = all.find((o) => o.name === name);
  if (!found) {
    if (actor.kind === "public") return fail("unauthorized", "This operation needs a key", "Add Authorization: Bearer <key>.");
    return fail("not_found", `There is no operation "${name}"`, `You can use: ${all.map((o) => o.name).join(", ")}`);
  }
  if (!TYPES.object!(input)) return fail("invalid", "The input must be an object");
  assertInput(found, input as Data);
  const { reason, requestId, preview, ...rest } = input as Data;
  if (found.effect === "read") return found.run(shop, actor, input as Data, {});
  if (typeof reason === "string" && reason.length > 500) return fail("invalid", "reason can have at most 500 characters");
  if (requestId !== undefined && !/^[\w.:-]{1,128}$/.test(requestId as string)) return fail("invalid", "requestId uses letters, digits and . _ : -, up to 128 characters");
  return found.run(shop, actor, rest, {
    ...(reason ? { reason: (reason as string).replace(/\s+/g, " ").trim() } : {}),
    ...(requestId ? { requestId: requestId as string } : {}),
    ...(preview ? { preview: true } : {}),
  });
}
