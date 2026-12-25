/* ---- To print, and to scan ---- */
Object.assign(t, ja ? { code: "コード" } : { code: "Code" });

/**
 * A QR code (ISO/IEC 18004) out of a text: bytes, versions 1 to 10, level M, which still reads with 15 % of it dirty or torn.
 * That holds 213 bytes, which is a long address. Returns rows of true for dark, or null when the text is longer.
 */
const qr = (() => {
  // For each version: error correction bytes per block, and how many blocks of how many data bytes.
  const BLOCKS = [[10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]], [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]], [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]];
  const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const [EXP, LOG] = [new Uint8Array(512), new Uint8Array(256)];
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = (x << 1) ^ (x > 127 ? 0x11d : 0); }
  const times = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  /** What the data leaves when it is divided by the generator. */
  const correction = (data, n) => {
    let by = [1];
    for (let i = 0; i < n; i++) { const next = new Array(by.length + 1).fill(0); by.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= times(c, EXP[i]); }); by = next; }
    const rest = [...data, ...new Array(n).fill(0)];
    for (let i = 0; i < data.length; i++) { const lead = rest[i]; if (lead) by.forEach((c, j) => (rest[i + j] ^= times(c, lead))); }
    return rest.slice(data.length);
  };
  const MASKS = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3), (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2];
  /** How hard a pattern is to read: long runs, blocks, what looks like a corner, and too much of one color. */
  const harm = (grid) => {
    const n = grid.length;
    let sum = 0, dark = 0;
    for (const at of [(i, j) => grid[i][j], (i, j) => grid[j][i]]) for (let i = 0; i < n; i++) {
      let run = 0, line = "";
      for (let j = 0; j < n; j++) { run = j && at(i, j) === at(i, j - 1) ? run + 1 : 1; if (run === 5) sum += 3; else if (run > 5) sum++; line += at(i, j) ? 1 : 0; }
      for (const look of ["10111010000", "00001011101"]) for (let k = line.indexOf(look); k >= 0; k = line.indexOf(look, k + 1)) sum += 40;
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { dark += grid[i][j]; if (i && j && grid[i][j] === grid[i - 1][j] && grid[i][j] === grid[i][j - 1] && grid[i][j] === grid[i - 1][j - 1]) sum += 3; }
    return sum + 10 * Math.floor(Math.abs((20 * dark) / (n * n) - 10));
  };
  return (said) => {
    const bytes = new TextEncoder().encode(said);
    const version = BLOCKS.findIndex(([, blocks], i) => blocks.reduce((a, b) => a + b) * 8 >= 4 + (i < 9 ? 8 : 16) + bytes.length * 8) + 1;
    if (!version) return null;
    const [extra, blocks] = BLOCKS[version - 1];
    const room = blocks.reduce((a, b) => a + b);
    let bits = "0100" + bytes.length.toString(2).padStart(version < 10 ? 8 : 16, "0") + [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("");
    bits = bits.padEnd(Math.min(room * 8, bits.length + 4), "0");
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
    const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
    for (let i = 0; data.length < room; i++) data.push(i % 2 ? 0x11 : 0xec);
    let from = 0;
    const parts = blocks.map((n) => data.slice(from, (from += n)));
    const checks = parts.map((p) => correction(p, extra));
    const woven = (lists) => Array.from({ length: Math.max(...lists.map((l) => l.length)) }, (_, i) => lists.map((l) => l[i])).flat().filter((b) => b !== undefined);
    const stream = [...woven(parts), ...woven(checks)].flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1));
    const n = 17 + 4 * version;
    // What is fixed: undefined is free for the data.
    const fixed = Array.from({ length: n }, () => new Array(n));
    const put = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) fixed[r][c] = v ? 1 : 0; };
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let i = -1; i < 8; i++) for (let j = -1; j < 8; j++) { const far = Math.max(Math.abs(i - 3), Math.abs(j - 3)); put(r + i, c + j, far !== 2 && far < 4); }
    for (const r of ALIGN[version - 1]) for (const c of ALIGN[version - 1]) if (fixed[r][c] === undefined) for (let i = -2; i < 3; i++) for (let j = -2; j < 3; j++) put(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1);
    for (let i = 8; i < n - 8; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0); }
    const remainder = (v, by, long) => { let rest = v << long; for (let i = 31 - Math.clz32(rest); i >= long; i--) if ((rest >> i) & 1) rest ^= by << (i - long); return (v << long) | rest; };
    const format = (mask) => {
      const v = remainder(mask, 0x537, 10) ^ 0x5412;
      for (let i = 0; i < 15; i++) {
        const bit = (v >> i) & 1;
        put(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, bit);
        put(8, i < 8 ? n - 1 - i : i === 8 ? 7 : 14 - i, bit);
      }
      put(n - 8, 8, 1);
    };
    format(0);
    if (version > 6) { const v = remainder(version, 0x1f25, 12); for (let i = 0; i < 18; i++) for (const [r, c] of [[Math.floor(i / 3), n - 11 + (i % 3)], [n - 11 + (i % 3), Math.floor(i / 3)]]) put(r, c, (v >> i) & 1); }
    const way = [];
    for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) { if (right === 6) right--; for (let i = 0; i < n; i++) for (const c of [right, right - 1]) { const r = up ? n - 1 - i : i; if (fixed[r][c] === undefined) way.push([r, c]); } }
    let best = null;
    MASKS.forEach((mask, k) => {
      format(k);
      const grid = fixed.map((row) => [...row]);
      way.forEach(([r, c], i) => (grid[r][c] = (stream[i] ?? 0) ^ (mask(r, c) ? 0 : 1)));
      const bad = harm(grid);
      if (!best || bad < best.bad) best = { bad, grid };
    });
    return best.grid;
  };
})();
/** Always dark on white with its white edge, since many readers need both. */
const codeOf = (said) => {
  const grid = said && qr(said);
  if (!grid) return h("span.dim", {}, "–");
  const n = grid.length + 8;
  return s("svg", { class: "code", viewBox: `0 0 ${n} ${n}`, role: "img", "aria-label": `${t.code}: ${said}`, "shape-rendering": "crispEdges" }, s("rect", { width: n, height: n, fill: "#fff" }), s("path", { fill: "#000", d: grid.map((row, r) => row.map((v, c) => (v ? `M${c + 4} ${r + 4}h1v1h-1z` : "")).join("")).join("") }));
};
/** What goes into the code is the value as it is kept, not as people read it. */
const codeFor = (view, r) => { const v = r[view.code]; return v === null || v === undefined ? "" : String(typeof v === "object" ? nameOf(v) : v); };

/** One record as a document. */
function paper(view) {
  const el = h("div", {});
  let asked = 0;
  return { el, async show([r]) {
    const mine = ++asked;
    if (!r) return el.replaceChildren(h("p.dim", {}, t.none));
    try {
      const [[one], ...lines] = await Promise.all([view.one, ...(view.with ?? []).map((w) => w.key)].map((key) => banto.load(key, { id: r.id })));
      if (mine !== asked || !one) return;
      const m = { unit: view.unit };
      const known = view.all.filter((f) => f.name !== view.fields[0].name).map((f) => [f, isState(view, f, one[f.name]) ? marked(view, f, one[f.name]) : full(f, one[f.name])]).filter(([, said]) => said);
      const long = ([f, said]) => ["markdown", "file"].includes(f.type) || (typeof said === "string" && said.length > 60);
      el.replaceChildren(h("article.paper", {}, h("h3", {}, titleOf(view, one)),
        h("dl", {}, known.filter((k) => !long(k)).map(([f, said]) => h("div", {}, h("dt", {}, labelOf(f)), h("dd", {}, said)))),
        (view.with ?? []).map((w, i) => { const rows = lines[i]; const sum = view.sum && w.fields.some((f) => f.name === view.sum); return h("section", {}, (view.with.length > 1 || !sum) && h("h4", {}, w.label), h("div.scroll", {}, h("table.plain", {}, h("thead", {}, h("tr", {}, w.fields.map((f) => h(`th${isNumber(rows, f) ? ".n" : ""}`, { scope: "col" }, labelOf(f))))),
          h("tbody", {}, rows.map((row) => h("tr", {}, w.fields.map((f) => { const said = text(f, row[f.name]); return h(`td${typeof row[f.name] === "number" && !f.labels ? ".n" : said && wideOf(said) <= 14 ? ".short1" : ""}`, {}, said); }))), sum && h("tr.whole1", {}, h("th", { colSpan: w.fields.findIndex((f) => f.name === view.sum) || 1, scope: "row" }, t.total), h("td.n", {}, h("b", {}, measured(m, Number(rows.reduce((n, row) => n + Number(row[view.sum] ?? 0), 0).toPrecision(12))))), w.fields.slice(w.fields.findIndex((f) => f.name === view.sum) + 1).map(() => h("td", {})))))), rows.length === 100 && h("p.dim", {}, t.rest)); }),
        known.filter(long).map(([f, said]) => h("section", {}, h("h4", {}, labelOf(f)), h("div.long", {}, said)))));
    } catch (e) { if (mine === asked) el.replaceChildren(h("p.bad", {}, e.message)); }
  } };
}

const labels = (view) => listing(view, (rows) => h("div.labels", {}, rows.map((r) => h("div.label1", {}, codeOf(codeFor(view, r)), h("div", {}, h("b", {}, titleOf(view, r)), view.fields.slice(1).filter((f) => f.name !== view.code).map((f) => { const said = text(f, r[f.name]); return said && h("span", {}, typeof r[f.name] === "number" ? `${labelOf(f)} ` : "", said); }), view.value && h("strong", {}, measured(view, r[view.value])), h("small", {}, codeFor(view, r)))))));

const ticket = (view) => plain("div.tickets", (rows) => rows.map((r) => {
  const id = view.image && [r[view.image] ?? []].flat()[0];
  return h("article.ticket", {}, id && picture(id, ""), h("div", {}, h("h3", {}, titleOf(view, r)), h("dl", {}, view.fields.slice(1).filter((f) => f.name !== view.code).map((f) => { const said = isState(view, f, r[f.name]) ? marked(view, f, r[f.name]) : text(f, r[f.name]); return said && h("div", {}, h("dt", {}, labelOf(f)), h("dd", {}, said)); }))), h("div.stub", {}, codeOf(codeFor(view, r)), h("small", {}, codeFor(view, r))));
}));

Object.assign(kinds, { paper, labels, ticket });
css.push(`
.paper{border:1px solid var(--line);border-radius:4px;padding:clamp(1em,5cqi,2.75em);box-shadow:0 1px 2px #0001,0 8px 28px #0001;max-width:48em;margin:auto;box-sizing:border-box}.paper h3{font-size:1.6em;margin-bottom:.6em}.paper dl{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,11em),1fr));gap:.7em 1.5em;margin:0 0 1.25em}.paper dt,.ticket dt{font-size:.8125em;color:var(--dim)}.paper dd,.ticket dd{margin:0;overflow-wrap:anywhere}.paper table{width:100%;border-collapse:collapse}.paper .short1{white-space:nowrap}.paper td{min-width:4em}.paper td:first-child{min-width:5.5em}.paper td,.paper th{padding-right:.8em}.paper thead th{border-bottom:2px solid var(--ink)}.paper tbody td{border-bottom:1px solid var(--line)}.whole1 td,.whole1 th{border:0!important;font-size:1.15em;color:var(--ink);text-align:right;padding-top:.8em}.whole1 th{font-weight:500;font-size:1em;padding-right:1.5em}.paper section{margin-top:.75em}.paper .long{white-space:pre-wrap}
.code{display:block;border-radius:6px;width:100%;height:auto}.labels{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,16em),1fr));gap:.6em}.label1{display:grid;grid-template-columns:6.5em 1fr;gap:.8em;align-items:center;border:1px dashed color-mix(in srgb,var(--ink) 30%,transparent);border-radius:8px;padding:.6em}.label1 b,.label1 span,.label1 strong,.label1 small{display:block;overflow-wrap:anywhere;line-height:1.4}.label1 strong{font-size:1.35em}.label1 small{color:var(--dim)}
.ticket{border:1px solid var(--line);border-radius:18px;overflow:hidden;max-width:24em;margin:0 auto 1em;box-shadow:0 1px 2px #0001,0 10px 30px #0001}.ticket>img{display:block;width:100%;max-height:13em;object-fit:cover}.ticket>div{padding:1.1em 1.35em}.ticket h3{font-size:1.45em;line-height:1.35;margin-bottom:.5em}.ticket dl{display:grid;grid-template-columns:repeat(auto-fill,minmax(8em,1fr));gap:.6em 1em;margin:0}.ticket .stub{position:relative;border-top:2px dashed var(--line);text-align:center;padding-top:1.4em}.stub::before,.stub::after{content:"";position:absolute;top:-.8em;left:-.8em;width:1.5em;height:1.5em;border-radius:50%;background:var(--back);border:1px solid var(--line)}.stub::after{left:auto;right:-.8em}.stub .code{width:12.5em;margin:0 auto .5em;max-width:100%}.stub small{color:var(--dim);overflow-wrap:anywhere}
`);
