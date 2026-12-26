import { PUBLIC } from "./actors.ts";
import { STATUS } from "./errors.ts";
import { isCondition } from "./expr.ts";
import { jsonSchema } from "./fields.ts";
import type { Op } from "./ops.ts";
import { type Actor, type Blueprint, type Data, type Field, isComputed, isOpen } from "./types.ts";
import type { Workspace } from "./workspace.ts";

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: "object", properties, ...(required.length ? { required } : {}) });
const list = (items: Schema): Schema => ({ type: "array", items });
const content = (schema: Schema) => ({ content: { "application/json": { schema } } });
const string: Schema = { type: "string" };
const time: Schema = { type: "string", format: "date-time" };

/** Anything can be empty when it comes back. */
const empty = (schema: Schema): Schema => {
  if (Array.isArray(schema.enum)) return { ...schema, type: ["string", "null"], enum: [...schema.enum, null] };
  return typeof schema.type === "string" ? { ...schema, type: [schema.type, "null"] } : schema;
};

function shown(field: Field, bp: Blueprint, collection: string): Schema {
  if (!isComputed(field)) return empty(jsonSchema(field));
  const about = [field.label, field.description].filter(Boolean).join(": ");
  const type = field.type === "rollup" && ["count", "sum"].includes(field.op) ? { type: "number" } : field.type === "formula" && isCondition(field.expr, bp, collection) ? { type: ["boolean", "null"] } : {};
  return { ...type, readOnly: true, ...(about ? { description: about } : {}) };
}

/**
 * The workspace as an OpenAPI description, for whoever writes a program against it.
 * It comes from the same table of operations as every entrance, and like describe it only names what this member may use.
 */
export function openapi(workspace: Workspace, actor: Actor, ops: Op[], safe: ReadonlySet<string>): Data {
  const bp = workspace.blueprint;
  const schemas: Record<string, Schema> = {
    Error: object({ error: object({ code: { type: "string", enum: Object.keys(STATUS) }, message: string, hint: string, details: {} }, ["code", "message"]) }),
    Asked: { ...object({ change: string, state: { const: "waiting" }, url: string, message: string }, ["change", "state"]), description: "Nothing has changed yet. A person decides at url, and then it runs exactly as shown." },
  };
  const can = { read: [] as string[], create: [] as string[], update: [] as string[], delete: [] as string[] };
  for (const [name, c] of Object.entries(bp.collections)) {
    const readable = workspace.readable(actor, name);
    for (const verb of ["read", "create", "update", "delete"] as const) if (workspace.grants(actor, name, verb).length) can[verb].push(name);
    const fields = Object.entries(c.fields);
    const about = [c.label, c.description].filter(Boolean).join(": ");
    if (readable.size) {
      const system = Object.fromEntries(Object.entries({ createdAt: time, createdBy: string, updatedAt: time, updatedBy: string }).filter(([n]) => readable.has(n)));
      schemas[name] = { ...object({ id: string, version: { type: "integer" }, ...system, ...Object.fromEntries(fields.filter(([n]) => readable.has(n)).map(([n, f]) => [n, shown(f, bp, name)])) }, ["id", "version"]), ...(about ? { description: about } : {}) };
    }
    for (const verb of ["create", "update"] as const) {
      const grants = workspace.grants(actor, name, verb);
      if (!grants.length) continue;
      const open = fields.filter(([n, f]) => isOpen(f) && grants.some((g) => !g.fields || g.fields.includes(n)));
      const needed = verb === "create" ? open.filter(([, f]) => f.required && f.default === undefined).map(([n]) => n) : [];
      schemas[`${name}_${verb}`] = { ...object(Object.fromEntries(open.map(([n, f]) => [n, f.required ? jsonSchema(f) : empty(jsonSchema(f))])), needed), additionalProperties: false };
    }
  }

  const any = (names: string[]): Schema => {
    const known = names.filter((n) => schemas[n]);
    return known.length > 1 ? { anyOf: known.map(ref) } : known.length ? ref(known[0]!) : { type: "object" };
  };
  const change: Schema = { type: "string", description: "The id of this change, for undo" };
  const answers: Record<string, () => Schema> = {
    find: () => object({ records: list(any(can.read)), next: { type: ["string", "null"], description: "Pass it as cursor for the next page. null at the end" } }),
    get: () => object({ record: any(can.read), moved: { type: "boolean", description: "true when the value of field was an earlier one" } }, ["record"]),
    summarize: () => object({ rows: list({ type: "object" }) }),
    create: () => ({ anyOf: [object({ record: any(can.create), change }), object({ created: { type: "integer" }, ids: list(string), change })] }),
    update: () => ({ anyOf: [object({ record: any(can.update), change }), object({ updated: { type: "integer" }, change })] }),
    free_time: () => object({ free: list(object({ by: { type: "object" }, name: string, from: string, to: string, left: { type: "number" } }, ["from", "to"])), note: string }, ["free"]),
    delete: () => object({ deleted: { type: ["string", "integer"] }, change }),
  };
  /** The body, narrowed to the collections this member may use. */
  const body = (op: Op): Schema => {
    const verb = op.name === "find" || op.name === "get" || op.name === "summarize" ? "read" : op.name as keyof typeof can;
    const plain = (properties: Record<string, Schema>): Schema => ({ ...object(properties, op.required), additionalProperties: false });
    if (op.name === "free_time") return plain({ ...op.input, collection: { ...op.input.collection, enum: workspace.bookable(actor) } });
    if (!op.input.collection || !can[verb]) return plain(op.input);
    if (verb !== "create" && verb !== "update") return plain({ ...op.input, collection: { ...op.input.collection, enum: can[verb] } });
    const each = can[verb].map((name) => {
      const data = ref(`${name}_${verb}`);
      return plain({ ...op.input, collection: { const: name }, data, records: list(verb === "create" ? data : object({ id: string, version: { type: "integer" }, data }, ["id", "data"])) });
    });
    return each.length === 1 ? each[0]! : { oneOf: each };
  };
  const failed = { default: { description: "It did not happen. code says why", ...content(ref("Error")) } };
  const paths: Record<string, Data> = {};
  for (const op of ops) {
    if (["dump", "load", "openapi"].includes(op.name)) continue;
    const writes = op.effect !== "read";
    const about = { summary: op.title, description: op.description, tags: [bp.actions?.[op.name] ? "actions" : "standard"] };
    const responses = {
      200: { description: "Done", ...content(answers[op.name]?.() ?? (writes ? { type: "object", properties: { change } } : { type: "object" })) },
      ...(writes ? { 202: { description: "Waiting for a person", ...content(ref("Asked")) } } : {}),
      ...failed,
    };
    const input = body(op);
    paths[`/api/${op.name}`] = {
      ...(safe.has(op.name) ? { get: {
        operationId: `${op.name}_get`, ...about, responses,
        parameters: Object.entries(((input.properties ?? op.input) as Record<string, Schema>)).map(([name, { description, ...schema }]) => ({
          name, in: "query", ...(op.required.includes(name) ? { required: true } : {}), ...(description ? { description } : {}),
          ...(schema.type === "object" ? content(schema) : { schema, ...(schema.type === "array" ? { style: "form", explode: false } : {}) }),
        })),
      } } : {}),
      post: { operationId: op.name, ...about, requestBody: { required: op.required.length > 0, ...content(input) }, responses },
    };
  }

  const inPath = (name: string, description: string) => ({ name, in: "path", required: true, description, schema: string });
  const binary = { content: { "*/*": { schema: { type: "string", format: "binary" } } } };
  const reading = (summary: string, operationId: string, parameters: unknown[]) => ({ get: {
    operationId, summary, tags: ["files"], parameters: [...parameters, { name: "Range", in: "header", description: "Only a part, such as bytes=0-999", schema: string }],
    responses: { 200: { description: "The content", ...binary }, 206: { description: "The part", ...binary }, ...failed },
  } });
  if (Object.values(bp.collections).some((c) => Object.values(c.fields).some((f) => f.type === "file" || f.type === "markdown"))) {
    paths["/files/{id}"] = reading("Read a file", "file", [inPath("id", "id of the file")]);
    paths["/files/{collection}/{id}/{field}"] = reading("Read the file a field holds now", "file_of", [inPath("collection", "Name of the collection"), inPath("id", "id of the record"), inPath("field", "Name of the field")]);
  }
  if (workspace.shelf.canUpload(actor)) {
    const file = object({ id: string, name: string, type: string, size: { type: "integer" } });
    const state = object({ upload: { type: "string", description: "This will be the id of the file" }, partSize: { type: "integer" }, parts: { type: "integer" }, have: list({ type: "integer" }) });
    paths["/api/files"] = { ...paths["/api/files"], post: {
      operationId: "upload", summary: "Send a file of up to 90 MB", tags: ["files"], parameters: [{ name: "name", in: "query", required: true, schema: string }],
      requestBody: { required: true, ...binary }, responses: { 200: { description: "Stored. Put the id in a field of type file", ...content(object({ file })) }, ...failed },
    } };
    paths["/api/uploads"] = { post: {
      operationId: "upload_start", summary: "Send a larger file in parts, or go on with one", tags: ["files"],
      requestBody: { required: true, ...content(object({ name: string, type: string, size: { type: "integer" }, mark: { type: "string", description: "Tells one version of the file from another, such as when it was last changed" } }, ["name", "type", "size"])) },
      responses: { 200: { description: "Send the parts that are not in have", ...content(state) }, ...failed },
    } };
    paths["/api/uploads/{upload}/{n}"] = { put: {
      operationId: "upload_part", summary: "Send one part, counted from 1", tags: ["files"], parameters: [inPath("upload", "From the start"), { ...inPath("n", "Which part"), schema: { type: "integer", minimum: 1 } }],
      requestBody: { required: true, ...binary }, responses: { 200: { description: "Arrived" }, ...failed },
    } };
    paths["/api/uploads/{upload}"] = { post: {
      operationId: "upload_finish", summary: "Finish when all parts are there", tags: ["files"], parameters: [inPath("upload", "From the start")],
      responses: { 200: { description: "Stored", ...content(object({ file })) }, ...failed },
    } };
  }

  const open = !!workspace.roles(PUBLIC).length;
  return {
    openapi: "3.1.0",
    info: {
      title: bp.name, version: String(workspace.rev),
      description: [bp.description, `For the ${actor.roles ? `roles ${actor.roles.join(", ")}` : `role ${actor.role}`}. Times come back in UTC; one sent without an offset is read as ${bp.timezone ?? "UTC"}. The version is the revision of the blueprint, and this description follows it.`].filter(Boolean).join("\n\n"),
    },
    servers: [{ url: "/" }],
    ...(actor.kind === "public" ? {} : { security: open ? [{ key: [] }, {}] : [{ key: [] }] }),
    tags: [{ name: "actions", description: "What people do in this workspace" }, { name: "standard", description: "Reading and writing records" }, { name: "files" }],
    paths,
    components: { ...(actor.kind === "public" ? {} : { securitySchemes: { key: { type: "http", scheme: "bearer" } } }), schemas },
  };
}
