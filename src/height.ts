/**
 * How high a piece of our own SQL is, as SQLite counts it. Durable Objects refuse an expression over 100, node:sqlite one over 1000,
 * so Obanto counts for itself and gives the same answer in both.
 *
 * An operator or function is one higher than the highest thing in it. While SQLite reads a SELECT inside an expression, it adds the height
 * of that expression to those within, but a SELECT after FROM is no part of the height of what stands around it. That is why a value moved there costs next to nothing.
 * It never says less than SQLite does, and seldom much more.
 */
export function height(sql: string): number {
  const tokens = sql.match(/'(?:[^']|'')*'|"[^"]*"|[\w.?$]+|\|\||[<>!=]=|<>|[^\s]/g) ?? [];
  let at = 0;

  /** own is the height by itself, below what the SELECTs in it add. */
  interface Size { own: number; below: number }

  /** Reads up to the bracket or END that closes it. */
  function group(): Size & { select: boolean } {
    const all: Size = { own: 0, below: 0 };
    let select = false;
    let from = false;
    let operators = 0;
    let part: Size = { own: 0, below: 0 };
    let word = "";
    const next = () => {
      const own = part.own + operators;
      if (select) {
        if (!from) all.own = Math.max(all.own, own);
        all.below = Math.max(all.below, own + part.below);
      } else {
        all.own = Math.max(all.own, own);
        all.below = Math.max(all.below, part.below);
      }
      operators = 0;
      part = { own: 0, below: 0 };
    };
    const add = (own: number, below = 0) => (part = { own: Math.max(part.own, own), below: Math.max(part.below, below) });
    while (at < tokens.length) {
      const token = tokens[at++]!;
      const upper = token.toUpperCase();
      const before = word;
      word = upper;
      if (token === ")" || upper === "END") break;
      if (token === "(" || upper === "CASE") {
        const inside = group();
        // What is chosen from is read by itself.
        if (from && inside.select) all.below = Math.max(all.below, inside.below);
        else add(inside.own + (inside.select || upper === "CASE" || (/^\w+$/.test(before) && !WORDS.has(before)) ? 1 : 0), inside.below);
        word = "";
      } else if (upper === "SELECT") select = true;
      else if (upper === "FROM" || upper === "JOIN") {
        next();
        from = true;
      } else if (upper === "WHERE" || upper === "ON" || upper === "ORDER" || upper === "LIMIT" || upper === "GROUP") {
        next();
        from = false;
      } else if (token === "," || upper === "WHEN" || upper === "THEN" || upper === "ELSE") next();
      else if (upper === "NOT" ? before !== "IS" : OPERATORS.has(upper)) operators++;
      else if (!WORDS.has(upper)) add(/^[A-Z]\w*\./.test(upper) ? 2 : 1);
    }
    next();
    return { ...all, select };
  }
  const { own, below } = group();
  return own + below + 1;
}

const OPERATORS = new Set(["AND", "OR", "IS", "IN", "||", "==", "!=", "<=", ">=", "<>", "=", "<", ">", "+", "-", "*", "/", "%"]);
const WORDS = new Set([...OPERATORS, "NOT", "SELECT", "FROM", "WHERE", "ON", "JOIN", "CROSS", "ORDER", "GROUP", "BY", "LIMIT", "WHEN", "THEN", "ELSE", "AS", "DESC", "DISTINCT"]);
