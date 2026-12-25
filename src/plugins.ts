import type { AnyPlugin } from "./plugin.ts";

/** The plugins that are installed. They do nothing until the blueprint uses them. */
export const PLUGINS: readonly AnyPlugin[] = [];
