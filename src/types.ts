export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Data = Record<string, unknown>;

interface FieldBase {
  label?: string;
  description?: string;
  required?: boolean;
  /** 値、または "=" で始まる式。 */
  default?: Json;
  unique?: boolean;
  /** create / update では変えられない。変えられるのは操作（actions）だけ。 */
  locked?: boolean;
}
export type Field = FieldBase &
  (
    | { type: "text" | "markdown"; maxLength?: number; pattern?: string }
    | { type: "number"; integer?: boolean; min?: number; max?: number }
    | { type: "boolean" | "date" | "datetime" | "member" | "json" }
    | { type: "select"; options: string[]; labels?: Record<string, string>; multiple?: boolean }
    | { type: "ref"; to: string; multiple?: boolean }
    | { type: "file"; accept?: string[]; multiple?: boolean }
    | { type: "list"; fields: Record<string, Field> }
    | { type: "formula"; expr: string }
    | {
        type: "rollup";
        from: string;
        via: string;
        op: "count" | "sum" | "min" | "max";
        field?: string;
        where?: string;
      }
  );

export interface Check {
  check: string;
  message: string;
}
export interface Collection {
  label?: string;
  description?: string;
  fields: Record<string, Field>;
  rules?: Check[];
  unique?: string[][];
  sort?: string;
  /** 人の承認が要る条件。どの操作を通って書いても、自分で承認できる人のほかは、番頭も含めた全員に効く。 */
  ask?: Partial<Record<"create" | "update" | "delete", true | string>>;
  /** true なら、確認のたびに端末で本人を確かめる。 */
  faceId?: boolean;
}
export interface Step {
  if?: string;
  each?: string;
  set?: Data;
  create?: string;
  as?: string;
  update?: string;
  delete?: string | true;
  where?: string;
}
export interface Action {
  label?: string;
  description?: string;
  on?: string;
  input?: Record<string, Field>;
  require?: Check[];
  /** 人の承認が要る条件。自分で承認できる人が行うときを除き、番頭も含めた全員に効く。 */
  ask?: true | string;
  /** true なら、確認のたびに端末で本人を確かめる。 */
  faceId?: boolean;
  steps: Step[];
}
export interface Grant {
  where?: string;
  fields?: string[];
  ask?: true | string;
}
export type Permission = boolean | "ask" | Grant;
export type Verb = "read" | "create" | "update" | "delete";
export interface Role {
  label?: string;
  description?: string;
  can?: Record<string, boolean | "read" | Partial<Record<Verb, Permission>>>;
  run?: Record<string, Permission>;
  approve?: boolean | string[];
  journal?: boolean;
  undo?: boolean;
  upload?: boolean;
  limit?: string;
}
export interface Hook {
  on: string | string[];
  when?: string;
  url: string;
  body?: Json;
}
export interface Job {
  every: string;
  run: string;
  where?: string;
}
/** 店のすべてを表す 1 つの JSON。データの形、業務の決まり、できる操作、誰に何を任せるか。 */
export interface Blueprint {
  name: string;
  description?: string;
  timezone?: string;
  /** AI やプログラム 1 つあたりの、書き込みの上限。役割に limit があれば、そちらを使う。 */
  agentLimit?: string;
  /** 端末で本人を確かめた接続で、会話の中で答えられる時間。最後に人が答えてから数える。既定は 8h、0m なら毎回。 */
  session?: string;
  /** 答え続けていても、端末での確認からこの時間で終わる。既定は 24h。 */
  sessionMax?: string;
  collections: Record<string, Collection>;
  actions?: Record<string, Action>;
  roles?: Record<string, Role>;
  hooks?: Record<string, Hook>;
  jobs?: Record<string, Job>;
  /** 足した部品（プラグイン）と、その設定。 */
  plugins?: Record<string, Data>;
}

/** person は人、agent は AI やプログラム、public は鍵のない訪問者、system は定期実行。 */
export type Kind = "person" | "agent" | "public" | "system";
export interface Actor {
  id: string;
  name: string;
  role: string;
  kind: Kind;
  /** 公開の書き込みを数える単位（IP アドレスなど）。 */
  origin?: string;
  /** どの接続から来たか。本人の確認が効くのは、この接続だけ。 */
  connection?: string;
}

export interface Row {
  id: string;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt: string | null;
  data: Data;
}
export const SYSTEM_FIELDS = {
  id: "id",
  version: "version",
  createdAt: "created_at",
  createdBy: "created_by",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
} as const;
export type SystemField = keyof typeof SYSTEM_FIELDS;
export const isSystemField = (name: string): name is SystemField =>
  Object.hasOwn(SYSTEM_FIELDS, name);
export const isComputed = (field: Field) => field.type === "formula" || field.type === "rollup";
