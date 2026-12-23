import type { Blueprint, Data } from "./types.ts";

/**
 * プラグイン（部品）。芯にない使い道を、芯を変えずに足す。
 *
 * コードは、店を動かす側が src/plugins.ts に並べて入れる。使うかどうかは店が決め、
 * 設計図の plugins に、その部品の名前と設定を書いたときだけ働く。だから、足すのも外すのも会話で済む。
 *
 * 部品にも越えられない線がある。データは鍵のない訪問者としてしか読めず、芯の使っている場所は受け持てない。
 * 部品の返す HTML は、芯が必ず切り離して動かすので、承認のパスキーには手が届かない。
 */
export interface Plugin<C = Data> {
  /** 設計図の plugins に書く名前。 */
  name: string;
  /** 何ができるか。まだ足していない店の AI が、これを読んで使いどきを知る。 */
  summary: string;
  /** 設定の書き方の手引き（Markdown）。 */
  guide: string;
  /** 設定の検査。間違いを見つけた分だけ bad に渡す。場所は、設定の中の位置で書く。 */
  check(config: C, bp: Blueprint, bad: (at: string, message: string) => void): void;
  /** 間違いではないが、思いどおりにならないもの。plan と apply の結果に載る。 */
  notes?(config: C, bp: Blueprint): string[];
  /** 設定の変更点。書かなければ、変更はいつも人に確かめる。足すときの before と、外すときの after は null。 */
  changes?(before: C | null, after: C | null): PluginChange[];
  /** describe に載せる、いまの設定のあらまし。 */
  describe?(config: C): Data;
  /** 部品が誰にでも見せているファイルか。 */
  shows?(config: C, file: string): boolean;
  /** HTTP の受け持ち。自分の場所でなければ null を返す。 */
  fetch?(host: Host<C>, request: Request, url: URL): Response | null | Promise<Response | null>;
}
/** 設定の形の違う部品を、1 つの配列に並べるための型。 */
// biome-ignore lint: 設定の形は、部品ごとの check が確かめる
export type AnyPlugin = Plugin<any>;
export interface PluginChange {
  path: string;
  kind: "add" | "change" | "remove";
  careful: boolean;
  before?: unknown;
  after?: unknown;
}
export interface Host<C = Data> {
  config: C;
  blueprint: Blueprint;
  /** 鍵のない訪問者として、標準の操作を呼ぶ。public の役割に許したことだけができる。 */
  visit(op: string, input: Data): Data;
}

/** 芯の使っている場所。部品は受け持てない。 */
export const CORE_PATH = /^\/(api|mcp|ask|join|oauth|files|health|person\.js|confirm\.js|\.well-known)(\/|$)/;

/** この店が使っている部品と、その設定。 */
export const active = (plugins: readonly AnyPlugin[], bp: Blueprint) =>
  plugins.flatMap((plugin) => {
    const config = bp.plugins && Object.hasOwn(bp.plugins, plugin.name) ? bp.plugins[plugin.name] : undefined;
    return config ? [{ plugin, config }] : [];
  });

/**
 * 部品の中身は AI が書くことがあり、スクリプトも動く。承認のページと同じ場所で動かすと、
 * 「ログイン」に見せかけて、人の Face ID を承認に使えてしまう。だから、どの店のものでもない場所として動かす。
 */
const APART = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation allow-downloads allow-modals; frame-ancestors 'self'";
export function apart(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", APART);
  headers.set("Permissions-Policy", "publickey-credentials-get=(), publickey-credentials-create=()");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.delete("Set-Cookie");
  return new Response(response.body, { status: response.status, headers });
}
