/* ---- Over time ---- */
Object.assign(t, ja ? { mean: "平均", upper: "上の限界", lower: "下の限界", later: "か月後", odd: (n) => `ふだんの幅から外れた所：${n}`, ohlc: ["始値", "高値", "安値", "終値"], all: "この期間の合計" }
  : { mean: "Mean", upper: "Upper limit", lower: "Lower limit", later: "months later", odd: (n) => `Outside the usual limits: ${n}`, ohlc: ["Open", "High", "Low", "Close"], all: "In all" });

/** Each time as a hundred. What is left by rounding goes to the largest, so that they add up. */
const shares = (asked) => chart(asked, (view, rows) => ({
  view: { ...view, whole: null, measures: view.measures.map((m) => ({ ...m, unit: "%" })) },
  rows: rows.map((r) => {
    const all = view.measures.reduce((n, m) => n + Math.max(0, r[m.name] ?? 0), 0);
    if (!all) return r;
    const out = view.measures.map((m) => Math.round((1000 * Math.max(0, r[m.name] ?? 0)) / all) / 10);
    const top = out.indexOf(Math.max(...out));
    out[top] = Math.round(10 * (100 - out.reduce((n, v, i) => (i === top ? n : n + v), 0))) / 10;
    return { ...r, ...Object.fromEntries(view.measures.map((m, i) => [m.name, out[i]])) };
  }),
}));
const cumulative = (asked) => chart(asked, (view, rows) => {
  const keys = [...view.measures.map((m) => m.name), ...(view.whole ? ["total"] : [])];
  const sums = Object.fromEntries(keys.map((k) => [k, 0]));
  return { view: { ...view, marks: asked.goal === undefined ? [] : [{ v: asked.goal, label: numbers.format(asked.goal) }] }, rows: rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, (sums[k] = Number((sums[k] + (r[k] ?? 0)).toPrecision(12)))])) })) };
});
const YEARS = 4;
const years = (asked) => chart(asked, (view, rows) => {
  const [m] = view.measures;
  const known = new Map(rows.filter((r) => r[view.by.name]).map((r) => [r[view.by.name], r[m.name]]));
  const keys = [...known.keys()].sort();
  const list = [...new Set(keys.map((k) => k.slice(0, 4)))].sort().reverse().slice(0, YEARS);
  // Between the first and the last month there is, a month without a record is one with nothing.
  const at = (key) => known.get(key) ?? (m.sums && key > keys[0] && key < keys.at(-1) ? 0 : null);
  return {
    view: { ...view, last: Number(keys.at(-1).slice(5)) - 1, measures: list.map((y) => ({ ...m, name: y, label: ja ? `${y}年` : y, sums: false })), names: (v) => month(`${thisYear}-${v}`) },
    rows: Array.from({ length: 12 }, (_, i) => { const mm = String(i + 1).padStart(2, "0"); return { [view.by.name]: mm, ...Object.fromEntries(list.map((y) => [y, at(`${y}-${mm}`)])) }; }),
  };
});
/** The limits go by how much one value differs from the one before (an XmR chart), so that a single odd one does not widen them. */
function control(asked) {
  const note = h("p.dim", {});
  const part = chart(asked, (view, rows) => {
    const [m] = view.measures;
    const values = rows.map((r) => r[m.name]).filter((v) => typeof v === "number");
    note.textContent = "";
    if (values.length < 6) return { view, rows };
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const moves = values.slice(1).reduce((n, v, i) => n + Math.abs(v - values[i]), 0) / (values.length - 1);
    const [low, high] = [mean - 2.66 * moves, mean + 2.66 * moves];
    const brief = (v) => numbers.format(Number(v.toPrecision(3)));
    const lowest = low > 0 || Math.min(...values) < 0;
    const odd = (r) => typeof r[m.name] === "number" && (r[m.name] > high || (lowest && r[m.name] < low));
    const those = rows.filter(odd);
    note.textContent = those.length ? t.odd(those.map((r) => groupName(view, r)).join(ja ? "、" : ", ")) : "";
    return { view: { ...view, free: true, odd, marks: [{ v: mean, label: `${t.mean} ${brief(mean)}` }, { v: high, label: `${t.upper} ${brief(high)}` }, ...(lowest ? [{ v: low, label: `${t.lower} ${brief(low)}` }] : [])] }, rows };
  });
  part.el.insertBefore(note, part.el.children[2]);
  return part;
}

function candles(view) {
  let rows = [], at = null;
  const says = h("p.says", { "aria-live": "polite" });
  const m = { unit: view.unit };
  const four = [view.open, view.high, view.low, view.close];
  const say = () => { const r = rows[at ?? rows.length - 1]; says.replaceChildren(...(r ? [h("span.dim", {}, day(dayOf(r[view.by]))), ...four.map((f, i) => h("span", {}, h("span.dim", {}, t.ohlc[i]), h("b", {}, measured(m, r[f]))))] : [])); };
  const { el, again } = sized((box, width, size) => {
    const height = Math.round(Math.min(320, Math.max(200, width * 0.5)));
    const values = rows.flatMap((r) => [r[view.high], r[view.low]]);
    const ticks = steps(Math.min(...values), Math.max(...values));
    const said = ticks.map((v) => numbers.format(v));
    const left = Math.max(...said.map(wideOf)) * size + 8;
    const [top, bottom] = [size * 0.7, height - size * 1.8];
    const y = (v) => bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (bottom - top);
    const band = (width - left) / rows.length;
    const x = (i) => left + band * (i + 0.5);
    const svg = svgOf(width, height, view.title);
    ticks.forEach((v, i) => svg.append(s("line", { class: "grid", x1: left, x2: width, y1: y(v), y2: y(v) }), s("text", { x: left - 8, y: y(v) + size * 0.35, "text-anchor": "end" }, said[i])));
    const name = (r) => dated(new Date(`${dayOf(r[view.by])}T00:00Z`), { month: "numeric", day: "numeric" }, "UTC");
    const every = Math.ceil((size * 4.4) / band);
    for (let i = rows.length - 1; i >= 0; i -= every) if (x(i) > left + size) svg.append(s("text", { x: Math.min(x(i), width - size * 1.4), y: height - size * 0.35, "text-anchor": "middle" }, name(rows[i])));
    const mark = s("line", { class: "mark", y1: top, y2: bottom, x1: -999, x2: -999 });
    svg.append(mark);
    const w = Math.max(1, Math.min(14, band * 0.65));
    rows.forEach((r, i) => {
      const [open, high, low, close] = four.map((f) => r[f]);
      const [a, b] = [y(Math.max(open, close)), y(Math.min(open, close))];
      svg.append(s("g", { class: close < open ? "down" : "c0" }, s("line", { class: "wick", x1: x(i), x2: x(i), y1: y(high), y2: y(low) }), s("rect", { class: "body1", x: x(i) - w / 2, y: a, width: w, height: Math.max(1, b - a) })));
    });
    const move = (e) => { at = Math.min(rows.length - 1, Math.max(0, Math.floor((e.clientX - svg.getBoundingClientRect().left - left) / band))); for (const end of ["x1", "x2"]) mark.setAttribute(end, x(at)); say(); };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { at = null; for (const end of ["x1", "x2"]) mark.setAttribute(end, -999); say(); } });
    box.replaceChildren(svg);
  });
  const note = h("p.dim", {});
  return { el: h("div", {}, says, el, note), show(data) { rows = data.filter((r) => r[view.by] && four.every((f) => typeof r[f] === "number")).reverse(); at = null; el.hidden = !rows.length; note.textContent = rows.length ? "" : t.none; say(); if (rows.length) again(); } };
}

/** Every one of the second thing over time, however many they are. */
function strands(view, rows) {
  const [m] = view.measures;
  const times = between([...new Set(rows.map((r) => r[view.by.name]).filter((v) => ![null, undefined, ""].includes(v)))].sort((a, b) => (a < b ? -1 : 1))).slice(-view.limit);
  const all = new Map();
  for (const r of rows) {
    const at = times.indexOf(r[view.by.name]);
    if (at < 0) continue;
    const v = r[view.split.name];
    const id = place(v) ?? "";
    if (!all.has(id)) all.set(id, { id, name: groupName({ by: view.split }, r), values: times.map(() => (m.sums ? 0 : null)) });
    all.get(id).values[at] = r[m.name] ?? all.get(id).values[at];
  }
  return { times, list: [...all.values()] };
}
const sparks = (view) => plain("div.sparks", (rows) => {
  const [m] = view.measures;
  const { times, list } = strands(view, rows);
  if (!list.length) return [];
  const sum = (o) => o.values.reduce((n, v) => n + (v ?? 0), 0);
  const name = (i) => groupName(view, { [view.by.name]: times[i] }, true);
  return [h("p.dim", {}, times.length > 1 ? `${name(0)}${t.to}${name(times.length - 1)}` : name(0)), ...list.sort((a, b) => sum(b) - sum(a)).slice(0, 40).map((o) => {
    const [low, high] = [Math.min(...o.values.filter((v) => v !== null), m.sums ? 0 : Infinity), Math.max(...o.values.filter((v) => v !== null))];
    const at = (v, i) => `${(2 + (96 * i) / Math.max(1, times.length - 1)).toFixed(1)} ${(26 - (22 * (v - low)) / (high - low || 1)).toFixed(1)}`;
    const known = o.values.map((v, i) => [v, i]).filter(([v]) => v !== null);
    const [last, i] = known.at(-1);
    const [was] = known.at(-2) ?? [null];
    const by = was ? (last - was) / Math.abs(was) : null;
    return h("div", {}, h("span", {}, o.name), s("svg", { viewBox: "0 0 100 30", preserveAspectRatio: "none", role: "img", "aria-label": known.map(([v]) => rounded(v)).join(", ") }, s("path", { class: "stroke c0", "vector-effect": "non-scaling-stroke", d: `M${known.map(([v, i]) => at(v, i)).join("L")}` }), s("path", { class: "end c0", "vector-effect": "non-scaling-stroke", d: `M${at(last, i)}h0` })), h("b", {}, measured(m, last), h("small", {}, by === null ? "" : `${by > 0 ? "↑" : by < 0 ? "↓" : ""}${percent(Math.abs(by))}`)));
  })];
});

const RANKS = 7;
function bump(view) {
  let list = [], times = [];
  const { el, again } = sized((box, width, size) => {
    const height = size * 2.6 * Math.min(RANKS + 1, list[0].of) + size * 2;
    const y = (rank) => size * (1 + 2.6 * (rank - 0.5));
    const right = Math.min(width * 0.36, Math.max(...list.map((o) => wideOf(o.name))) * size + 12);
    const [from, to] = [size * 1.8, width - right - size];
    const x = (i) => (times.length > 1 ? from + ((to - from) * i) / (times.length - 1) : to);
    const svg = svgOf(width, height, view.title);
    const names = times.map((v) => groupName(view, { [view.by.name]: v }, true));
    const every = Math.ceil(((Math.max(...names.map(wideOf)) + 0.8) * size * times.length) / (to - from || 1));
    for (let i = times.length - 1; i >= 0; i -= every) svg.append(s("text", { x: x(i), y: height - 4, "text-anchor": "middle" }, names[i]));
    list.forEach((o, k) => {
      let path = "", down = false;
      o.ranks.forEach((rank, i) => { if (rank === null || rank > RANKS + 1) { down = false; return; } const [px, py] = [x(i), y(rank)]; path += down ? `C${(x(i - 1) + px) / 2} ${y(o.ranks[i - 1])} ${(x(i - 1) + px) / 2} ${py} ${px} ${py}` : `M${px} ${py}`; down = true; });
      const g = s("g", { class: `c${k}` }, s("title", {}, o.name), s("path", { class: "stroke thick", d: path, pathLength: 1 }));
      o.ranks.forEach((rank, i) => { if (rank === null || rank > RANKS + 1 || (every > 1 && i < times.length - 1 && i % every !== (times.length - 1) % every)) return; g.append(s("circle", { class: "spot1", r: size * 0.8, cx: x(i), cy: y(rank) }), s("text", { class: "on", x: x(i), y: y(rank) + size * 0.33, "text-anchor": "middle" }, String(rank))); });
      svg.append(g, s("text", { class: "ink", x: to + size * 1.2, y: y(o.ranks.at(-1)) + size * 0.35 }, cutTo(o.name, right / size)));
    });
    box.replaceChildren(svg);
  });
  const note = h("p.dim", {});
  return { el: h("div", {}, el, note), show(rows) {
    const all = strands(view, rows);
    times = all.times;
    all.list.forEach((o) => (o.ranks = []));
    times.forEach((_, i) => { const order = all.list.filter((o) => o.values[i]).sort((a, b) => b.values[i] - a.values[i]); all.list.forEach((o) => o.ranks.push(o.values[i] ? order.indexOf(o) + 1 : null)); });
    list = all.list.filter((o) => o.ranks.at(-1)).sort((a, b) => a.ranks.at(-1) - b.ranks.at(-1)).slice(0, RANKS);
    if (list.length) list[0].of = all.list.length;
    el.hidden = !list.length;
    note.textContent = list.length ? "" : t.none;
    if (list.length) again();
  } };
}

/** The more, the darker. One day far above the others does not make all of them pale. */
const deep = (values) => { const list = values.filter((v) => v > 0).sort((a, b) => a - b); const high = list[Math.floor((list.length - 1) * 0.95)] || 1; return (v) => (v > 0 ? `--part:${Math.round(18 + 82 * Math.min(1, v / high))}%` : null); };
/** What is pressed or pointed at in cells is said above them. */
const telling = (box, says, usual) => {
  const say = (e) => { const cell = e.target.closest("[data-says]"); if (cell) says.textContent = cell.dataset.says; };
  box.addEventListener("pointerover", say);
  box.addEventListener("click", say);
  box.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") says.textContent = usual(); });
};
function heatmap(view) {
  const [m] = view.measures;
  let turned = 0, asked = 0, all = "";
  const [says, body, note] = [h("p.saying", { "aria-live": "polite" }), h("div", {}), h("p.dim", {})];
  const window = () => view.window.map((d) => { const at = new Date(`${d}T00:00Z`); at.setUTCFullYear(at.getUTCFullYear() + turned); return iso(at); });
  const turn = turner((by) => { turned += by; load(); });
  const load = async (first) => {
    const mine = ++asked;
    const [from, to] = window();
    const at = new Date(`${from}T00:00Z`);
    at.setUTCMonth(at.getUTCMonth() + 6);
    const middle = iso(at);
    try {
      const rows = (await Promise.all([banto.load(view.key, { from, to: middle }), first ?? banto.load(view.key, { from: middle, to })])).flat();
      if (mine !== asked) return;
      const known = new Map(rows.map((r) => [r[view.by.name], r[m.name]]));
      const paint = deep([...known.values()]);
      turn.head.textContent = `${month(from.slice(0, 7), { year: "numeric", month: "short" })}${t.to}${month(iso(Date.parse(to) - DAYS).slice(0, 7), { year: "numeric", month: "short" })}`;
      all = `${t.all} ${measured(m, rows.reduce((n, r) => n + (r[m.name] ?? 0), 0))}`;
      says.textContent = all;
      body.replaceChildren(yearOf(from, to, (d) => h(`i.cell${d === today ? ".now1" : ""}`, { "data-says": `${day(d)}  ${measured(m, known.get(d) ?? 0)}`, style: paint(known.get(d)) })));
      note.textContent = "";
    } catch (e) { note.textContent = e.message; }
  };
  telling(body, says, () => all);
  return { el: h("div", {}, turn.el, says, body, note), show: (rows) => void load(turned ? undefined : rows) };
}
const HOURS_LEAST = 8;
function punchcard(view) {
  const [m] = view.measures;
  const says = h("p.saying", { "aria-live": "polite" });
  let usual = "";
  const part = plain("div.punch", (rows) => {
    const list = rows.filter((r) => typeof r[view.weekday] === "number" && typeof r[view.hour] === "number");
    if (!list.length) return (says.textContent = ""), [];
    const known = new Map(list.map((r) => [`${r[view.weekday]} ${r[view.hour]}`, r[m.name]]));
    let [low, high] = [Math.min(...list.map((r) => r[view.hour])), Math.max(...list.map((r) => r[view.hour])) + 1];
    high = Math.min(24, Math.max(high, low + HOURS_LEAST));
    low = Math.min(low, high - HOURS_LEAST);
    const paint = deep([...known.values()]);
    const name = (d, weekday) => dated(new Date(Date.UTC(2024, 0, d)), { weekday }, "UTC");
    const top = list.reduce((a, b) => (b[m.name] > a[m.name] ? b : a));
    const said = (d, at, v) => `${name(d, "long")} ${at}:00–${at + 1}:00  ${measured(m, v)}`;
    says.textContent = usual = said(top[view.weekday], top[view.hour], top[m.name]);
    const range = Array.from({ length: high - low }, (_, i) => low + i);
    const every = range.length > 12 ? 3 : 2;
    return h("div.punches", { style: `--n:${range.length}` }, h("span", {}), range.map((at, i) => h("small", {}, i % every ? "" : String(at))), [1, 2, 3, 4, 5, 6, 7].map((d) => [h("span.dim", {}, name(d, "short")), range.map((at) => { const v = known.get(`${d} ${at}`) ?? 0; return h("i.cell", { "data-says": said(d, at, v), style: paint(v) }); })]));
  });
  telling(part.box, says, () => usual);
  part.el.prepend(says);
  return part;
}
const cohort = (view) => plain("div.scroll", (rows) => {
  const [m] = view.measures;
  const known = new Map();
  for (const r of rows) if (r[view.by.name]) { if (!known.has(r[view.by.name])) known.set(r[view.by.name], new Map()); known.get(r[view.by.name]).set(r[view.across], r[m.name]); }
  if (!known.size) return [];
  const starts = between([...known.keys()].sort()).slice(-24).reverse();
  const long = Math.min(24, Math.max(...[...known.values()].flatMap((k) => [...k.keys()])) + 1);
  const since = (start) => (Number(thisYear) - Number(start.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(start.slice(5));
  return h("table.plain.matrix", {}, h("thead", {}, h("tr", {}, h("th", {}, m.unit), Array.from({ length: long }, (_, i) => h("th.n", { scope: "col" }, i === 1 ? (ja ? `1${t.later}` : "1 month") : String(i))))),
    h("tbody", {}, starts.map((start) => { const first = known.get(start)?.get(0); return h("tr", {}, h("th", { scope: "row" }, month(start)), Array.from({ length: long }, (_, i) => { const v = known.get(start)?.get(i) ?? (i <= since(start) ? 0 : null); return h("td.n", { title: first && v !== null ? percent(v / first) : null, style: first && v ? `--part:${Math.round(Math.min(1, v / first) * 45)}%` : null }, v === null ? "" : rounded(v)); })); })));
});

Object.assign(kinds, { area: (view) => chart(view), shares, cumulative, years, control, candles, sparks, bump, heatmap, punchcard, cohort });
css.push(`
.wick{stroke:currentColor;stroke-width:1.5}.body1{fill:currentColor;rx:1px}svg text.on{fill:var(--card);font-weight:700;font-size:.9em}path.thick{stroke-width:3}
.sparks>div{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(4em,1.4fr) auto;gap:1em;align-items:center;border-top:1px solid var(--line);padding:.35em 0}.sparks svg{width:100%;height:2.4em}.sparks b{text-align:right;font-variant-numeric:tabular-nums;min-width:4.5em}.sparks small{display:block;color:var(--dim);font-weight:500;font-size:.8125em}path.end{stroke:currentColor;stroke-width:7;stroke-linecap:round}
.cell{display:block;aspect-ratio:1;border-radius:3px;background:color-mix(in srgb,var(--main) var(--part,0%),color-mix(in srgb,var(--ink) 6%,var(--card)))}.cell:hover{outline:2px solid var(--ink)}.now1{outline:1.5px solid var(--dim)}.saying{margin:0 0 .5em;font-weight:600;font-variant-numeric:tabular-nums}
.punches{display:grid;grid-template-columns:auto repeat(var(--n),minmax(0,1fr));gap:2px;align-items:center;max-width:44em}.punches .cell{aspect-ratio:auto;height:2.1em}.punches span{padding-right:.5em}.punches small{color:var(--dim);font-size:.75em;overflow:visible;white-space:nowrap}
`);
