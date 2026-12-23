export interface Line {
  kind: "-" | "+" | " ";
  text: string;
}
const CELLS_MAX = 4_000_000;

/** What differs between two texts, line by line, with one unchanged line around each place. "…" stands for what was left out. */
export function lines(before: string, after: string): Line[] {
  const [a, b] = [before.split("\n"), after.split("\n")];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const [x, y] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  const all: Line[] = a.slice(0, head).map((text) => ({ kind: " ", text }));
  const gone = (text: string): Line => ({ kind: "-", text });
  const come = (text: string): Line => ({ kind: "+", text });
  // Two very different long texts would take too much memory to match up. Then the middle is shown as replaced.
  if (x.length * y.length > CELLS_MAX) all.push(...x.map(gone), ...y.map(come));
  else {
    const width = y.length + 1;
    const same = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        same[i * width + j] = x[i] === y[j] ? same[(i + 1) * width + j + 1]! + 1 : Math.max(same[(i + 1) * width + j]!, same[i * width + j + 1]!);
    for (let i = 0, j = 0; i < x.length || j < y.length; )
      if (i < x.length && j < y.length && x[i] === y[j]) all.push({ kind: " ", text: x[i++]! }), j++;
      else if (j >= y.length || (i < x.length && same[(i + 1) * width + j]! >= same[i * width + j + 1]!)) all.push(gone(x[i++]!));
      else all.push(come(y[j++]!));
  }
  all.push(...a.slice(a.length - tail).map((text): Line => ({ kind: " ", text })));
  const near = (i: number) => all[i]?.kind !== undefined && all[i]!.kind !== " ";
  const shown: Line[] = [];
  let skipped = false;
  all.forEach((line, i) => {
    if (near(i) || near(i - 1) || near(i + 1)) {
      if (skipped) shown.push({ kind: " ", text: "…" });
      skipped = false;
      shown.push(line);
    } else skipped = true;
  });
  if (skipped) shown.push({ kind: " ", text: "…" });
  return shown;
}
