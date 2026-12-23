export type SqlValue = string | number | null;
export type SqlRow = Record<string, SqlValue>;

/**
 * 保存先に求めるのはこの 2 つだけ。どちらも同期で、tx の中に他の処理は割り込まない。
 * Node では node:sqlite、Cloudflare では Durable Object の SQLite が実装する。
 */
export interface Db {
  all(sql: string, ...params: SqlValue[]): SqlRow[];
  /** fn が例外を投げたら、すべて元に戻して投げ直す。入れ子にはしない。 */
  tx<T>(fn: () => T): T;
}

/**
 * 式の中の値は、JSON 配列にまとめて 1 個の引数で渡す。
 * SQL に値を埋め込まずに済み、Durable Object の「引数は 100 個まで」にも触れない。
 */
export class Params {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(value ?? null);
    return `json_extract(?1,'$[${this.values.length - 1}]')`;
  }

  /** 配列の各要素を行として読む。has() や in に使う。 */
  each(value: unknown[]): string {
    this.values.push(value);
    return `json_each(?1,'$[${this.values.length - 1}]')`;
  }

  get json(): string {
    return JSON.stringify(this.values);
  }
}
