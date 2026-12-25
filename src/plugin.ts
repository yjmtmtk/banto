import type { Question } from "./shortcuts.ts";
import type { Blueprint, Data } from "./types.ts";

/**
 * Plugins add uses the core does not have, without changing the core.
 *
 * Whoever runs Banto lists the code in src/plugins.ts. The workspace decides whether to use it:
 * it only works once its name and settings are in plugins of the blueprint, so adding and removing takes one conversation.
 *
 * Some lines a plugin cannot cross. It reads data only as a visitor without a key, and cannot take over paths of the core.
 * The core always isolates the HTML it returns, so the passkeys that approve are out of reach.
 */
export interface Plugin<C = Data> {
  /** The name used in plugins of the blueprint. */
  name: string;
  /** What it does. An AI in a workspace without it reads this to know when to add it. */
  summary: string;
  /** How to write the settings (Markdown). */
  guide: string;
  /** Checks the settings. Calls bad for each mistake, with the place inside the settings. */
  check(config: C, bp: Blueprint, bad: (at: string, message: string) => void): void;
  /** Not mistakes, but not what was meant either. Shown in the result of plan and apply. */
  notes?(config: C, bp: Blueprint): string[];
  /** Checks something made outside the workspace that uses this plugin, such as a page, or one about a record of a collection. Returns what is wrong, one sentence each. */
  inspect?(config: C, bp: Blueprint, text: string, of?: string): { problems: string[]; notes: string[] };
  /** What changed in the settings. Without this, any change asks a person. before is null when added, after when removed. */
  changes?(before: C | null, after: C | null): PluginChange[];
  /** A summary of the settings for describe. */
  describe?(config: C): Data;
  /** Whether the plugin shows this file, of this type, to everyone. */
  shows?(config: C, file: string, type: string): boolean;
  /** The path where visitors see this record. null when they cannot see it, undefined when no page is for it. */
  page?(host: Host<C>, collection: string, id: string): string | null | undefined;
  /** Text fields that addresses go by. The workspace can then tell which record had an earlier value. */
  names?(config: C, bp: Blueprint): { collection: string; field: string }[];
  /** Ready-made cards for the dashboard, so that an AI names what to show instead of writing a page. */
  cards?: Cards<C>;
  /** Commands for whoever runs the workspace, by the first word of each. For what is too large or too slow to go through an AI. */
  commands?: Record<string, Command>;
  /** Answers HTTP. What it marks `public` in Cache-Control is sent to every visitor, so it may depend only on the address. Returns null when the path is not its own. */
  fetch?(host: Host<C>, request: Request, url: URL): Response | null | Promise<Response | null>;
}
/** So that plugins with different settings fit in one array. */
// biome-ignore lint: each plugin's check looks at the shape
export type AnyPlugin = Plugin<any>;
export interface PluginChange {
  path: string;
  kind: "add" | "change" | "remove";
  careful: boolean;
  before?: unknown;
  after?: unknown;
}
export interface Command {
  /** The lines for banto help. */
  help: string;
  /** What it returns is printed. With `op`, it is what that operation answered, which may wait for a person. */
  run(desk: Desk): Promise<{ op?: string; answer: Data | string }>;
}
export interface Desk {
  words: string[];
  yes: boolean;
  /** The workspace is on this computer. */
  local: boolean;
  /** Runs an operation with the key the command has. */
  ask(op: string, input: Data): Promise<Data>;
  /** Puts a file into the workspace. What stopped goes on when the same one is sent again. */
  send(file: Outgoing): Promise<Data>;
}
/** A file that can be read in pieces, wherever it is. mark tells one state of it from another. */
export interface Outgoing {
  name: string;
  type: string;
  size: number;
  mark: string;
  read(from: number, length: number): Promise<Uint8Array>;
}
export interface Host<C = Data> {
  config: C;
  blueprint: Blueprint;
  /** Calls a standard operation as a visitor without a key. Only what the public role allows. */
  visit(op: string, input: Data): Data;
  /** The id of the record that had this value in this field before, if visitors may read it and could then. Only for the fields that `names` lists. */
  former(collection: string, field: string, value: string): string | null;
}

export interface Cards<C = Data> {
  /** How to write `view`, for the description of show_view. Short: every AI reads it at the start. */
  how: string;
  /**
   * Makes the card from what an AI wrote in `view`. This happens anew each time one is opened, for whoever opens it, so a card goes by the blueprint
   * and the plugin as they are now. It only shows: a card made here does nothing. Refuses with fail() what does not work for this reader.
   */
  draw(desk: CardDesk<C>, view: unknown): { data: Record<string, Question>; html: string; wide?: boolean; pictures?: boolean };
  /** What a card made here may reach. Only one whose draw() says `pictures` can, and never a page an AI wrote. */
  reaches?(config: C): Reach;
}
/** Servers such as https://maps.example, or a path of the workspace itself: whose pictures a page may show, and what it may read with a program. */
export interface Reach {
  pictures: string[];
  reads: string[];
}
export interface CardDesk<C = Data> {
  config: C;
  blueprint: Blueprint;
  /** The time zone of the workspace, and what day it is there. */
  zone: string;
  today: string;
  /** The fields this reader may read. None when they may not read the collection. A name or label of any other must not come out. */
  readable(collection: string): Set<string>;
}

/** Paths of the core. Plugins cannot have them. */
export const CORE_PATH = /^\/(api|mcp|ask|join|notify|dashboard|upload|oauth|files|preview|health|person\.js|confirm\.js|notify\.js|notify\.webmanifest|dashboard\.js|\.well-known)(\/|$)/;

/** The plugins this workspace uses, with their settings. */
export const active = (plugins: readonly AnyPlugin[], bp: Blueprint) =>
  plugins.flatMap((plugin) => {
    const config = bp.plugins && Object.hasOwn(bp.plugins, plugin.name) ? bp.plugins[plugin.name] : undefined;
    return config ? [{ plugin, config }] : [];
  });

/**
 * An AI may write what a plugin shows, scripts included. Running in the same origin as the confirmation page,
 * it could pose as a login and use the person's Face ID to approve. So it runs in an origin of its own.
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
