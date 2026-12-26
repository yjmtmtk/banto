import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * A place for file contents: a folder on Node, R2 on Cloudflare, or any S3-compatible store.
 * Contents go through as streams of a known size, so the size of a file never depends on memory.
 */
export type Content = ReadableStream | Uint8Array;
export interface Blobs {
  /** Written next to each file on record, so that the workspace knows where its content is. */
  readonly name: string;
  put(id: string, body: Content, type: string, size: number): Promise<void>;
  /** from and to are the first and last byte. */
  get(id: string, range?: { from: number; to: number }): Promise<Content | null>;
  delete(id: string): Promise<void>;
  /** A large file comes in parts of one size; only the last may be smaller. */
  begin(id: string, type: string): Promise<string>;
  part(id: string, token: string, n: number, body: Content, size: number, from: number): Promise<string>;
  finish(id: string, token: string, tags: string[]): Promise<void>;
  abort(id: string, token: string): Promise<void>;
  /** Tries everything the workspace needs, before the first file goes there. Throws what does not work. */
  check?(): Promise<void>;
}

/** The place that comes with the platform. */
export const OWN = "own";

export interface S3Settings {
  /** Such as https://s3.us-west-004.backblazeb2.com */
  endpoint: string;
  bucket: string;
  keyId: string;
  key: string;
  region?: string;
  /** Put before every name in the bucket. */
  prefix?: string;
}

export interface Places {
  blobs: Blobs | null;
  others: Blobs[];
  /** What is wrong with the settings, without any of their values. */
  problem?: string;
}

/**
 * Reads where files go from the settings of the server. Never from the blueprint: these are the credentials of whoever runs it.
 * OBANTO_FILES is the store in use, OBANTO_FILES_FROM one whose files should move here. Both are the JSON of S3Settings.
 * A mistake here must not close the workspace. It goes on with the place it has, and says what is wrong.
 */
export function places(own: Blobs | null, env: Record<string, unknown>, sized?: Sized): Places {
  const problems: string[] = [];
  const [to, from] = ["OBANTO_FILES", "OBANTO_FILES_FROM"].map((name) => {
    const text = env[name];
    if (typeof text !== "string" || !text.trim()) return null;
    const settings = readSettings(text);
    if (typeof settings !== "string") return s3(settings, sized);
    problems.push(`${name} ${settings}`);
    return null;
  });
  const blobs = to ?? own;
  return { blobs, others: [own, from].filter((b): b is Blobs => !!b && b !== blobs), ...(problems.length ? { problem: problems.join(". ") } : {}) };
}

/** Phones and word processors turn straight quotes into curly ones, and stores show their names in their own way. Both are read as meant. */
function readSettings(text: string): S3Settings | string {
  const plain = text.trim().replace(/[\u201c\u201d\u201e\u201f\uff02]/g, '"').replace(/[\u00a0\u3000]/g, " ").replace(/,\s*}/g, "}");
  let given: Record<string, unknown>;
  try {
    given = JSON.parse(plain) as Record<string, unknown>;
    if (!given || typeof given !== "object" || Array.isArray(given)) return "must be one JSON object in { }";
  } catch {
    return !plain.startsWith("{") || !plain.endsWith("}") ? "must be JSON that starts with { and ends with }" : "is not valid JSON. Each name and each value stands in double quotes, with a comma between them";
  }
  const names = { endpoint: ["endpoint"], bucket: ["bucket", "bucketname"], keyId: ["keyid", "accesskeyid", "applicationkeyid"], key: ["key", "applicationkey", "secretaccesskey"], region: ["region"], prefix: ["prefix"] };
  const found = Object.fromEntries(Object.entries(names).flatMap(([name, known]) => {
    const value = Object.entries(given).find(([k]) => known.includes(k.toLowerCase().replace(/[^a-z]/g, "")))?.[1];
    return typeof value === "string" && value.trim() ? [[name, value.trim()]] : [];
  })) as unknown as S3Settings;
  const missing = (["endpoint", "bucket", "keyId", "key"] as const).filter((k) => !found[k]);
  if (missing.length) return `needs ${missing.join(", ")}`;
  if (!/^https?:\/\//i.test(found.endpoint)) found.endpoint = `https://${found.endpoint}`;
  if (!URL.canParse(found.endpoint)) return "needs a URL as endpoint, such as https://s3.us-west-004.backblazeb2.com";
  return found;
}

/** Makes a stream carry its length, or fail when it is not exactly that long. Cloudflare has its own way. */
/** What looks wrong with the keys of a Backblaze account. It answers every mistake with the same code, so this says which one it probably is. */
function suspicion({ endpoint, keyId, key }: S3Settings): string {
  const region = /-(\d{3})\.backblazeb2\.com/.exec(endpoint)?.[1];
  if (!region) return "";
  if (/^K\d{3}/.test(keyId)) return ". keyId and key look swapped";
  if (/^[0-9a-f]{12}$/.test(keyId)) return ". keyId is that of the master key, which does not work here. Make a new application key";
  if (!/^\d{3}[0-9a-f]{22}$/.test(keyId)) return `. keyId should have 25 characters, digits and a to f, and this has ${keyId.length}`;
  if (keyId.slice(0, 3) !== region) return `. The endpoint is of region ${region}, but the key belongs to region ${keyId.slice(0, 3)}`;
  if (!/^K\d{3}[\w+/=-]{27}$/.test(key)) return `. key should start with K and have 31 characters, and this has ${key.length}`;
  return ". Both keys have the right form, so the key may have been deleted, or a character differs";
}

export type Sized = (body: ReadableStream, size: number) => ReadableStream;
export const counted: Sized = (body, size) => {
  let left = size;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      left -= chunk.byteLength;
      if (left < 0) out.error(new Error("The content is longer than declared"));
      else out.enqueue(chunk);
    },
    flush(out) {
      if (left > 0) out.error(new Error("The content ended early"));
    },
  }));
};

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const mac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const escape = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Amazon S3, Backblaze B2, Wasabi, R2 through its S3 address, MinIO: anything that speaks the S3 API with signature version 4. */
export function s3(settings: S3Settings, sized: Sized = counted): Blobs {
  const base = new URL(settings.endpoint);
  const region = settings.region ?? /^s3[.-]([a-z0-9-]+)\./.exec(base.hostname)?.[1] ?? "auto";
  const folder = settings.prefix ? `${settings.prefix.replace(/^\/|\/$/g, "")}/` : "";

  async function send(method: string, id: string, options: { query?: Record<string, string>; headers?: Record<string, string>; body?: Content | string; size?: number } = {}): Promise<Response> {
    const path = `${base.pathname.replace(/\/$/, "")}/${[settings.bucket, ...(id ? `${folder}${id}`.split("/") : [])].map(escape).join("/")}`;
    const query = Object.entries(options.query ?? {}).map(([k, v]) => `${escape(k)}=${escape(v)}`).sort().join("&");
    const at = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
    const scope = `${at.slice(0, 8)}/${region}/s3/aws4_request`;
    // The content is not signed, because that would mean reading it twice. TLS protects it on the way.
    const signed: Record<string, string> = { host: base.host, "x-amz-content-sha256": "UNSIGNED-PAYLOAD", "x-amz-date": at };
    const names = Object.keys(signed).join(";");
    const request = [method, path, query, ...Object.entries(signed).map(([k, v]) => `${k}:${v}`), "", names, "UNSIGNED-PAYLOAD"].join("\n");
    const secret = [scope.split("/")[0]!, region, "s3", "aws4_request"].reduce<string | Buffer>(mac, `AWS4${settings.key}`);
    const signature = mac(secret as Buffer, ["AWS4-HMAC-SHA256", at, scope, hash(request)].join("\n")).toString("hex");
    const { host: _, ...headers } = signed;
    const body = options.body instanceof ReadableStream ? sized(options.body, options.size!) : options.body;
    return fetch(`${base.origin}${path}${query ? `?${query}` : ""}`, {
      method,
      headers: {
        ...headers, ...options.headers,
        ...(options.size === undefined ? {} : { "Content-Length": String(options.size) }),
        Authorization: `AWS4-HMAC-SHA256 Credential=${settings.keyId}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
      },
      ...(body === undefined ? {} : { body: body as BodyInit, duplex: "half" }),
    } as RequestInit);
  }
  async function done(response: Response): Promise<string> {
    const text = await response.text();
    // Finishing a large file can answer 200 and still carry an error.
    if (!response.ok || text.includes("<Error>"))
      throw new Error(`The file store answered ${response.status} ${/<Code>([\w.]+)<\/Code>/.exec(text)?.[1] ?? ""}`.trim());
    return text;
  }
  const tag = (response: Response) => response.headers.get("ETag") ?? "";

  /**
   * Stores with versions, such as Backblaze B2, only hide what is deleted by name. Naming each version removes it for good.
   * Answers false where versions cannot be listed.
   */
  async function wipe(id: string, all = false): Promise<boolean> {
    const key = `${folder}${id}`;
    for (let round = 0; round < 10; round++) {
      const response = await send("GET", "", { query: { versions: "", prefix: key } });
      const text = await response.text();
      if (response.status === 403) throw new Error(`The file store answered 403 ${/<Code>([\w.]+)<\/Code>/.exec(text)?.[1] ?? ""}. The key must be allowed to list files, to delete them for good`);
      if (!response.ok || !text.includes("<ListVersionsResult")) return false;
      const found = [...text.matchAll(/<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)]
        .map(([, , part]) => ({ key: /<Key>([^<]*)<\/Key>/.exec(part!)?.[1] ?? "", version: /<VersionId>([^<]*)<\/VersionId>/.exec(part!)?.[1] ?? "null" }))
        .filter((v) => all ? v.key.startsWith(key) : v.key === key);
      if (!found.length) return true;
      for (const v of found) await done(await send("DELETE", v.key.slice(folder.length), { query: { versionId: v.version } }));
    }
    throw new Error("an earlier version is still there");
  }

  const store: Blobs = {
    name: `${base.host}/${settings.bucket}${folder ? `/${folder.slice(0, -1)}` : ""}`,
    async put(id, body, type, size) {
      await done(await send("PUT", id, { body, size, headers: { "Content-Type": type } }));
    },
    async get(id, range) {
      const response = await send("GET", id, range ? { headers: { Range: `bytes=${range.from}-${range.to}` } } : {});
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) await done(response);
      if (range && response.status !== 206) {
        await response.body?.cancel();
        throw new Error("The file store ignored the range");
      }
      return response.body;
    },
    async delete(id) {
      if (await wipe(id)) return;
      // Without a list of versions, as in R2, a file has only one.
      await done(await send("DELETE", id));
    },
    async begin(id, type) {
      const text = await done(await send("POST", id, { query: { uploads: "" }, headers: { "Content-Type": type } }));
      return /<UploadId>([^<]+)<\/UploadId>/.exec(text)?.[1] ?? Promise.reject(new Error("The file store gave no UploadId"));
    },
    async part(id, token, n, body, size) {
      const response = await send("PUT", id, { query: { partNumber: String(n), uploadId: token }, body, size });
      await done(response);
      return tag(response);
    },
    async finish(id, token, tags) {
      const body = `<CompleteMultipartUpload>${tags.map((t, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      await done(await send("POST", id, { query: { uploadId: token }, body, headers: { "Content-Type": "application/xml" } }));
    },
    async abort(id, token) {
      const response = await send("DELETE", id, { query: { uploadId: token } });
      if (response.status !== 404) await done(response);
      else await response.body?.cancel();
    },
    async check() {
      const id = `check_${randomBytes(8).toString("hex")}`;
      const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
        try {
          return await run();
        } catch (e) {
          throw new Error(`${what} does not work: ${e instanceof Error ? e.message : String(e)}${/ 40[13] /.test(String(e)) ? suspicion(settings) : ""}`);
        }
      };
      const bytes = async (content: Content | null) => new Uint8Array(await new Response(content as BodyInit).arrayBuffer());
      const size = 5 * 1024 * 1024;
      const big = new Uint8Array(size + 10).fill(7);
      big.set([1, 2, 3, 4], size - 2);
      await step("Writing", () => store.put(id, new TextEncoder().encode("0123456789"), "text/plain", 10));
      try {
        await step("Reading", async () => {
          if (new TextDecoder().decode(await bytes(await store.get(id, { from: 2, to: 4 }))) !== "234") throw new Error("other content came back");
        });
        await step("Writing in parts", async () => {
          const token = await store.begin(id, "text/plain");
          const tags = [await store.part(id, token, 1, big.subarray(0, size), size, 0), await store.part(id, token, 2, big.subarray(size), 10, size)];
          await store.finish(id, token, tags);
          if (String(await bytes(await store.get(id, { from: size - 2, to: size + 1 }))) !== "1,2,3,4") throw new Error("other content came back");
          await store.abort(id, await store.begin(id, "text/plain"));
        });
      } finally {
        await step("Deleting", async () => {
          await store.delete(id);
          if (await store.get(id)) throw new Error("the file is still there");
          // Also takes away what an earlier check could not.
          await wipe("check_", true);
        });
      }
    },
  };
  return store;
}
