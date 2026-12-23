import { describe } from "./describe.ts";
import { fail } from "./errors.ts";
import { jsonSchema } from "./fields.ts";
import { GUIDE } from "./assets.gen.ts";
import type { Shop, WriteOptions } from "./shop.ts";
import type { Actor, Data } from "./types.ts";

type Schema = Record<string, unknown>;
export interface Op {
  name: string;
  title: string;
  description: string;
  effect: "read" | "write" | "danger";
  /** CLI で、名前を省いて順に書ける引数。 */
  args: string[];
  input: Record<string, Schema>;
  required: string[];
  /** その人に見せるかどうか。見えない操作は、名前を知っていても呼べない。 */
  open: (shop: Shop, actor: Actor) => boolean;
  /** AI の道具として出すかどうか。人にしか決められないものと、鍵の本文が出るものは出さない。 */
  mcp: boolean;
  run: (shop: Shop, actor: Actor, input: Data, options: WriteOptions) => unknown;
}

const text = (description: string): Schema => ({ type: "string", description });
const flag = (description: string): Schema => ({ type: "boolean", description });
const number = (description: string): Schema => ({ type: "integer", description });
const object = (description: string): Schema => ({ type: "object", description });
const strings = (description: string): Schema => ({ type: "array", items: { type: "string" }, description });

/** AI の側は、応答が 60 秒ないと切ることが多い。その手前で返す。 */
export const WAIT_MAX = 45;
/** 1 つの店で同時に待てる数。超えたら、待たずにいまの状態を返す。 */
const WAITERS = 20;
const waiting = new WeakMap<Shop, number>();

const WRITE: Record<string, Schema> = {
  reason: text("なぜ変えるのか。1 行。帳簿に残る"),
  requestId: text("送り直しても 1 回しか実行しないための、依頼ごとの目印"),
  preview: flag("true なら、何が変わるかだけを返し、実際には変えない"),
};
const collection = text("コレクションの名前");
const id = text("レコードの id");
const version = number("読んだ時の version。渡すと、その後に変わっていた場合は conflict になる");
const WHERE = "条件の式。例: state == 'open' and total >= 1000";

const keeper = (shop: Shop, actor: Actor) => ["owner", "banto"].includes(actor.role);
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

function guide(shop: Shop, name?: string): string {
  if (name === undefined) {
    const list = shop.plugins.map((p) => `- \`${p.name}\`: ${p.summary}`).join("\n");
    return list ? `${GUIDE}\n### 使える部品\n\n${list}\n\n書き方は \`blueprint\` に \`{ "plugin": "名前" }\` を渡して読む。\n` : GUIDE;
  }
  return shop.plugins.find((p) => p.name === name)?.guide ?? fail("not_found", `部品「${name}」は入っていません`, `使えるもの: ${shop.plugins.map((p) => p.name).join(", ") || "なし"}`);
}

/** 標準の操作。HTTP、MCP、CLI は、どれもこの表だけを見て動く。 */
export const STANDARD: Op[] = [
  op("describe", "この店でできること", "自分の役割、使えるコレクションと項目、できる操作を返す。最初に呼ぶ。", "read",
    { collection: text("このコレクションだけを詳しく見る") }, [], () => true,
    (shop, actor, input) => describe(shop, actor, input.collection as string | undefined), { args: ["collection"] }),

  op("find", "探す", "条件に合うレコードを返す。続きは next を cursor に渡して読む。", "read", {
    collection, where: text(WHERE), search: text("文字の項目に含まれる言葉"),
    sort: text("並び順。- は大きい順。例: -createdAt,name"), limit: number("件数。既定 50、最大 500"),
    cursor: text("前回の next"), expand: strings("id の代わりに中身を返す、参照の項目"), html: flag("Markdown の項目を HTML で返す"),
  }, ["collection"], verb("read"), (shop, actor, input) => shop.find(actor, input)),

  op("get", "1 件を読む", "レコードを 1 件返す。", "read",
    { collection, id, expand: strings("id の代わりに中身を返す、参照の項目"), html: flag("Markdown の項目を HTML で返す") },
    ["collection", "id"], verb("read"), (shop, actor, input) => shop.get(actor, input)),

  op("summarize", "集計する", "件数、合計、平均などを、まとまりごとに返す。1 件ずつ読んで足し算をせず、これを使う。", "read", {
    collection, where: text(WHERE), group: strings("まとまりの式。例: [\"category\", \"month(soldAt)\", \"product.name\"]"),
    measures: object('名前と集計の式。例: {"売上": "sum(price * qty)", "件数": "count()"}'), sort: text("並べ替え。group か measures の名前。- は大きい順"),
  }, ["collection"], verb("read"), (shop, actor, input) => shop.summarize(actor, input)),

  op("create", "作る", "レコードを作る。data で 1 件、records で最大 500 件（全部入るか、1 件も入らないか）。", "write",
    { collection, data: object("項目名と値"), records: { type: "array", items: { type: "object" }, description: "項目名と値の配列" } },
    ["collection"], verb("create"), (shop, actor, input, options) => shop.create(actor, input, options)),

  op("update", "変える", "送った項目だけを変える。null を送ると空になる。", "write",
    { collection, id, version, data: object("変える項目と値") }, ["collection", "id", "data"], verb("update"),
    (shop, actor, input, options) => shop.update(actor, input, options), { args: ["collection", "id"] }),

  op("delete", "消す", "レコードを消す。undo で戻せる。", "danger", { collection, id, version }, ["collection", "id"],
    verb("delete"), (shop, actor, input, options) => shop.delete(actor, input, options)),

  op("asks", "伺いを見る", "承認待ちの依頼と、その結果を返す。state は waiting, approved, declined, failed, all。id と wait を渡すと、人が決めるまで待ち、決まったらすぐに返す。", "read",
    { id: text("伺いの id"), state: text("状態。既定は waiting"), wait: number(`id の伺いが決まるのを待つ秒数。${WAIT_MAX} まで`) }, [], () => true,
    (shop, actor, input) => shop.asks(actor, input), { args: ["id"] }),

  op("decide", "伺いを決める", "伺いを認めるか、断る。人だけができる。", "read",
    { id: text("伺いの id"), approve: flag("true で認める、false で断る"), note: text("ひとこと") }, ["id", "approve"],
    (shop, actor) => actor.kind === "person" && (actor.role === "owner" || !!shop.role(actor)?.approve),
    (shop, actor, input) => shop.decide(actor, input), { mcp: false, args: ["id"] }),

  op("end_session", "会話の中での確認を終える", "会話の中で確認に答えられる時間を、いますぐ終える。次の確認では、端末で本人を確かめる。「もう閉じて」と言われたら使う。", "write",
    {}, [], (_, actor) => actor.kind !== "public", (shop, actor, _, options) => (options.preview ? { preview: true } : shop.endSession(actor))),

  op("file_link", "ファイルを人に見せる", "ファイルを人がブラウザで開ける、15 分だけのリンクを作る。", "read", { id: text("ファイルの id") }, ["id"],
    (_, actor) => actor.kind !== "public", (shop, actor, input) => shop.fileLink(actor, String(input.id))),

  op("journal", "帳簿を見る", "いつ、誰が、何を、なぜ変えたかを、新しい順に返す。", "read", {
    collection, id, tx: text("取引の番号"), by: text("メンバーの id"), before: number("前回の next"), limit: number("件数。既定 50"),
  }, [], has("journal"), (shop, actor, input) => shop.journal(actor, input), { args: ["collection", "id"] }),

  op("undo", "取り消す", "取引を 1 つ、丸ごと元に戻す。その後に別の変更があれば conflict になる。", "danger",
    { tx: text("取引の番号（tx_…）") }, ["tx"], has("undo"), (shop, actor, input, options) => shop.undo(actor, input, options)),

  op("blueprint", "設計図を読む", "店の設計図を返す。guide を true にすると、設計図の書き方を返す。設計図を書く前に一度読む。", "read",
    { path: text("この部分だけを返す。例: roles、actions.book、plugins.site"), revision: number("前の版の番号"), guide: flag("書き方の手引きを返す"), plugin: text("guide と一緒に使い、この部品の手引きを返す") }, [], keeper,
    (shop, actor, input) => (input.guide || input.plugin ? { guide: guide(shop, input.plugin as string | undefined) } : shop.readBlueprint(actor, input))),

  op("plan", "設計図の変更を試す", "変更点と、既存のデータへの影響、承認が要るかを返す。何も変えない。", "read", {
    blueprint: object("設計図の全体"), patch: object("いまの設計図との差分。null を書いた場所は消える"),
    rename: object('項目の改名。例: {"customers.tel": "phone"}'), revision: number("戻したい版の番号"),
  }, [], keeper, (shop, actor, input) => shop.plan(actor, input)),

  op("apply", "設計図を変える", "設計図を変える。普段は patch で、変える所だけを送る。項目を消しても値は残り、戻せば読める。", "write", {
    blueprint: object("設計図の全体"), patch: object("いまの設計図との差分。null を書いた場所は消える"),
    rename: object('項目の改名。例: {"customers.tel": "phone"}'), revision: number("戻したい版の番号"),
    baseRevision: number("読んだ時の版。その後に変わっていたら conflict になる"),
  }, [], keeper, (shop, actor, input, options) => shop.apply(actor, input, options)),

  op("members", "メンバーを見る", "人と AI の一覧、役割、鍵の期限を返す。鍵の本文は返さない。", "read", {}, [], keeper,
    (shop, actor) => shop.members(actor)),

  op("messages", "通知の状況を見る", "外へ送る通知の、送信待ちと失敗を返す。", "read", {}, [], keeper,
    (shop, actor) => shop.messages(actor)),

  op("purge", "完全に消す", "消したレコードを、帳簿の中身も含めて完全に消す。戻せない。個人情報の消去に使う。", "danger",
    { collection, id }, ["collection", "id"], keeper, (shop, actor, input, options) => shop.purge(actor, input, options)),

  op("save_member", "メンバーを登録する", "人や AI を加える。役割を変える。disabled で止める。", "write", {
    id: text("小文字の英数字と - _"), name: text("表示名"), role: text("役割の名前"),
    kind: { type: "string", enum: ["person", "agent"], description: "人か、AI やプログラムか" }, disabled: flag("true で、すべての鍵が止まる"),
  }, ["id"], keeper, (shop, actor, input, options) => shop.saveMember(actor, input, options)),

  op("invite", "人を招く", "登録した人に渡す、端末を登録するリンクを作る。リンクは、認めた持ち主にだけ見える。", "write",
    { member: text("メンバーの id") }, ["member"], keeper, (shop, actor, input, options) => shop.invite(actor, input, options)),

  op("issue_key", "鍵を作る", "プログラムなどに持たせる鍵を作る。本文は、認めた持ち主に 1 度だけ見える。人には invite を使う。", "write",
    { member: text("メンバーの id"), label: text("使い道"), days: number("何日後に切れるか") }, ["member"], keeper,
    (shop, actor, input, options) => shop.issueKey(actor, input, options)),

  op("revoke_key", "鍵を止める", "鍵か、登録した端末を、すぐに使えなくする。", "danger", { id: text("鍵か端末の id。members で分かる") }, ["id"], keeper,
    (shop, actor, input, options) => shop.revokeKey(actor, input, options)),

  op("dump", "書き出す", "引っ越しのために、表を 500 行ずつ返す。", "read", { table: text("表の名前"), offset: number("前回の next") }, [], owner,
    (shop, actor, input) => shop.dump(actor, input), { mcp: false, args: ["table"] }),

  op("load", "読み込む", "dump した中身を、空の店に入れる。", "read", { tables: object("表の名前と行") }, ["tables"], owner,
    (shop, actor, input) => shop.load(actor, input), { mcp: false }),
];

/** 設計図に書いた操作を、標準の操作と同じ形にする。登録の手間はなく、書いた時点で全部の入口に現れる。 */
function custom(shop: Shop, actor: Actor): Op[] {
  return Object.entries(shop.blueprint.actions ?? {}).flatMap(([name, action]) => {
    const grant = shop.runGrant(actor, name);
    if (!grant) return [];
    const fields = action.input ?? {};
    const asks = [grant.ask, action.ask].includes(true) ? "実行には人の承認が要る。" : grant.ask || action.ask ? `「${[grant.ask, action.ask].filter(Boolean).join(" または ")}」のときは、人の承認が要る。` : "";
    return [{
      name,
      title: action.label ?? name,
      description: [action.description ?? action.label ?? name, asks].filter(Boolean).join(" "),
      effect: action.steps.some((s) => s.delete) ? "danger" as const : "write" as const,
      args: action.on ? ["id"] : [],
      input: {
        ...(action.on ? { id: text(`対象の ${action.on} の id`), version } : {}),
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

/** 応答の中の場所を、人が開ける URL にする。 */
export function linked(result: Data, base: string): Data {
  const asked = result.asked as Data | undefined;
  if (asked) return { ...result, asked: { ...asked, url: `${base}/ask/${String(asked.id)}` } };
  if (typeof result.path === "string") {
    const { path, ...rest } = result;
    return { ...rest, url: base + path };
  }
  if (result.invite === true) {
    const { key, invite: _, ...rest } = result;
    return { ...rest, url: `${base}/join#${String(key)}` };
  }
  return result;
}

/** 人が決めるのを待つ依頼か。 */
export const waits = (name: unknown, input: unknown) => name === "asks" && Number((input as Data | null)?.wait) > 0;

/**
 * call と同じ。ただし asks に wait があれば、決まるまで待ってから返す。
 * 店の中で 1 行を見るだけなので、AI が何度も聞き直すより、ずっと軽い。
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

/** すべての入口がここを通る。引数の形、見える操作か、の 2 つを確かめてから店に渡す。 */
export function call(shop: Shop, actor: Actor, name: string, input: unknown, viaMcp = false): unknown {
  const all = available(shop, actor).filter((o) => o.mcp || !viaMcp);
  const found = all.find((o) => o.name === name);
  if (!found) {
    if (actor.kind === "public") return fail("unauthorized", "この操作には鍵が必要です", "Authorization: Bearer <鍵> を付けてください。");
    return fail("not_found", `操作「${name}」はありません`, `使える操作: ${all.map((o) => o.name).join(", ")}`);
  }
  if (!TYPES.object!(input)) return fail("invalid", "引数はオブジェクトで渡してください");
  const problems: { field: string; message: string }[] = [];
  const standard = STANDARD.includes(found);
  for (const [key, value] of Object.entries(input as Data)) {
    const schema = Object.hasOwn(found.input, key) ? found.input[key]! : undefined;
    if (!schema) problems.push({ field: key, message: `この引数はありません（使えるもの: ${Object.keys(found.input).join(", ")}）` });
    // 設計図の操作の入力は、店が項目の型で検査する。ここでは共通の引数だけを見る。
    else if ((standard || key in WRITE || key === "id" || key === "version") && !TYPES[String(schema.type)]?.(value))
      problems.push({ field: key, message: `${String(schema.type)} が必要です` });
    else if (schema.items && standard && (value as unknown[]).some((v) => !TYPES[(schema.items as Schema).type as string]!(v)))
      problems.push({ field: key, message: `${(schema.items as Schema).type as string} の配列が必要です` });
  }
  for (const key of found.required) if ((input as Data)[key] === undefined && (standard || key === "id")) problems.push({ field: key, message: "必須です" });
  if (problems.length)
    return fail("invalid", `${name} の引数が正しくありません（${problems.map((p) => `${p.field}: ${p.message}`).join(" / ")}）`, undefined, problems);
  const { reason, requestId, preview, ...rest } = input as Data;
  if (found.effect === "read") return found.run(shop, actor, input as Data, {});
  if (typeof reason === "string" && reason.length > 500) return fail("invalid", "reason は 500 文字までです");
  if (requestId !== undefined && !/^[\w.:-]{1,128}$/.test(requestId as string)) return fail("invalid", "requestId は、英数字と . _ : - で 128 文字までです");
  return found.run(shop, actor, rest, {
    ...(reason ? { reason: (reason as string).replace(/\s+/g, " ").trim() } : {}),
    ...(requestId ? { requestId: requestId as string } : {}),
    ...(preview ? { preview: true } : {}),
  });
}
