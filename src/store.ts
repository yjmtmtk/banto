import { createHash, createHmac } from "node:crypto";

/**
 * A place for file contents: a folder on Node, R2 on Cloudflare, or any S3-compatible store.
 * Contents go through as streams of a known size, so the size of a file never depends on memory.
 */
export type Content = ReadableStream | Uint8Array;
export interface Blobs {
  /** Written next to each file on record, so that the shop knows where its content is. */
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

/**
 * Reads where files go from the settings of the server. Never from the blueprint: these are the credentials of whoever runs it.
 * BANTO_FILES is the store in use, BANTO_FILES_FROM one whose files should move here. Both are the JSON of S3Settings.
 */
export function places(own: Blobs | null, env: Record<string, unknown>, sized?: Sized): { blobs: Blobs | null; others: Blobs[] } {
  const [to, from] = ["BANTO_FILES", "BANTO_FILES_FROM"].map((name) => {
    const text = env[name];
    if (typeof text !== "string" || !text.trim()) return null;
    let settings: S3Settings;
    try {
      settings = JSON.parse(text) as S3Settings;
    } catch {
      throw new Error(`${name} must be JSON`);
    }
    // The values stay out of the message, because it goes to a log.
    const missing = (["endpoint", "bucket", "keyId", "key"] as const).filter((k) => typeof settings[k] !== "string" || !settings[k]);
    if (missing.length || !URL.canParse(settings.endpoint)) throw new Error(`${name} needs ${missing.join(", ") || "a URL as endpoint"}`);
    return s3(settings, sized);
  });
  const blobs = to ?? own;
  return { blobs, others: [own, from].filter((b): b is Blobs => !!b && b !== blobs) };
}

/** Makes a stream carry its length, or fail when it is not exactly that long. Cloudflare has its own way. */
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
    const path = `${base.pathname.replace(/\/$/, "")}/${[settings.bucket, ...`${folder}${id}`.split("/")].map(escape).join("/")}`;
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

  return {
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
      // Stores with versions, such as Backblaze B2, only hide what is deleted by name. Naming the version removes it for good.
      for (let i = 0; i < 5; i++) {
        const version = (await send("HEAD", id)).headers.get("x-amz-version-id");
        await done(await send("DELETE", id, version ? { query: { versionId: version } } : {}));
        if (!version) return;
      }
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
  };
}
