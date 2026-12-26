import type { Tx } from "./change.ts";
import { ObantoError } from "./errors.ts";
import { type Demand, demandOf, type Node } from "./expr.ts";
import type { SqlValue } from "./sql.ts";

/**
 * A rule can come later than the records, and time goes on. So a record may break one that nobody broke. It can still be changed, if that makes nothing
 * worse. Whether it does is asked only where a rule refuses: the change is taken back, how things were is asked by the same rules at the same moment,
 * and the change is done again, with what was broken already and is no worse borne.
 */

/** A rule that a change leaves broken. */
export interface Broke {
  collection: string;
  id: string;
  /** Which one: a rule by its number, or what has to be unique by its fields. */
  rule: string;
  /** What is asked of it, before and after. */
  ask: () => SqlValue[];
  /** What was answered after the change. */
  after: SqlValue[];
  /** Whether what was answered before makes this no worse. */
  bearable: (before: SqlValue[], after: SqlValue[]) => boolean;
  message: string;
  error: ObantoError;
}
export const placeOf = ({ collection, id, rule }: Pick<Broke, "collection" | "id" | "rule">) => `${collection}/${id} ${rule}`;

/** The refusal of a change that leaves rules broken. Whoever cannot try again passes it on as it is. */
export class Broken extends ObantoError {
  readonly list: Broke[];
  readonly now: Date;
  constructor(tx: Tx) {
    const { code, message, hint, details, say, tables } = tx.broken[0]!.error;
    super(code, message, hint, details, say);
    if (tables !== undefined) this.tables = tables;
    this.list = tx.broken;
    this.now = tx.now;
  }
}

/** What to ask to compare a rule before and after, and how to read the answers. */
export function measure(rule: string): { ask: Node[]; bearable: Broke["bearable"] } {
  const ask: Node[] = [];
  const put = (n: Node) => ask.push(n) - 1;
  type Read = (before: SqlValue[], after: SqlValue[]) => boolean;
  /** Broken as it may be, a part is no worse if it holds, or if it was broken and says the same or is no further from holding. */
  const walk = (demand: Demand): { holds: Read; fine: Read } => {
    if ("all" in demand) {
      const parts = demand.all.map(walk);
      return { holds: (b, a) => parts.every((p) => p.holds(b, a)), fine: (b, a) => parts.every((p) => p.fine(b, a)) };
    }
    if ("any" in demand) {
      const parts = demand.any.map(walk);
      const holds: Read = (b, a) => parts.some((p) => p.holds(b, a));
      return { holds, fine: (b, a) => holds(b, a) || parts.every((p) => p.fine(b, a)) };
    }
    const [at, far, reads] = [put(demand.holds), demand.far && put(demand.far), demand.reads.map(put)];
    const holds: Read = (_, after) => after[at] === 1;
    const closer: Read = (before, after) => far !== null && typeof before[far] === "number" && typeof after[far] === "number" && after[far] <= before[far];
    return { holds, fine: (b, a) => holds(b, a) || (b[at] !== 1 && (reads.every((i) => b[i] === a[i]) || closer(b, a))) };
  };
  const { fine } = walk(demandOf(rule));
  return { ask, bearable: fine };
}
