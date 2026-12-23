import type { AnyPlugin } from "./plugin.ts";
import { site } from "./plugins/site/index.ts";

/** 入れておく部品。ここに並べても、設計図に書くまでは働かない。 */
export const PLUGINS: readonly AnyPlugin[] = [site];
