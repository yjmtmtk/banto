/** The version of this engine. The same as in package.json and at the top of CHANGELOG.md; a test checks it. */
export const VERSION = "0.34.0";

/**
 * How the data is laid out. It goes up only when an earlier version could not work with the data any more.
 * Going back is possible between versions with the same format, so a new column that may be empty does not raise it.
 */
export const FORMAT = 5;

/**
 * What a workspace has instead once part of its journal is in the archive. An engine that does not know the archive would neither find nor
 * erase what is there, so it refuses. Whoever never used it can still go back.
 */
export const ARCHIVED = 6;
/** The same once records are in the archive too, which 0.24 does not know. The next FORMAT has to be above this. */
export const MOVED = 7;

/** Below 0 when a is the earlier one. Anything unknown counts as earlier than everything. */
export function compareVersions(a: string | null, b: string | null): number {
  const parts = (v: string | null) => (/^\d+\.\d+\.\d+$/.test(v ?? "") ? v!.split(".").map(Number) : [-1, 0, 0]);
  const [x, y] = [parts(a), parts(b)];
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}
