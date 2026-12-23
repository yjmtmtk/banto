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
/** サイトの 1 ページ。鍵のない訪問者に見えるものだけで描く。 */
export interface Page {
  title?: string;
  description?: string;
  /** 共有されたときの画像。 */
  image?: string;
  html?: string;
  /** "/news/{id}" のような場所で、1 件を選ぶコレクション。 */
  of?: string;
  noindex?: boolean;
  /** 変えるときに、人に確かめる。 */
  ask?: true;
  /** HTML の代わりに、このコレクションの RSS を出す。以下は、その項目の名前。 */
  feed?: string;
  item?: string;
  body?: string;
  date?: string;
  link?: string;
}
/** 店のすべてを表す 1 つの JSON。データの形、業務の決まり、できる操作、誰に何を任せるか。 */
export interface Blueprint {
  name: string;
  description?: string;
  timezone?: string;
  collections: Record<string, Collection>;
  actions?: Record<string, Action>;
  roles?: Record<string, Role>;
  hooks?: Record<string, Hook>;
  jobs?: Record<string, Job>;
  pages?: Record<string, Page>;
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
