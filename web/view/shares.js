/* ---- Parts of a whole ---- */
/** The parts from the largest on, and what is left of the whole. A state keeps its color, anything else gets one by its place. */
function slices(view, rows, data) {
  const [m] = view.measures;
  const list = rows.filter((r) => Number(r[m.name] ?? 0) > 0).map((r, i) => ({ name: groupName(view, r), v: r[m.name], tone: view.by.options ? tone(view.by, r[view.by.name]) : i < 7 ? `c${i}` : "c7" }));
  const shown = list.reduce((n, one) => n + one.v, 0);
  const all = Math.max(shown, Number(data[view.whole]?.[0]?.[m.name] ?? 0));
  if (all - shown > 1e-6 * all) list.push({ name: t.other, v: all - shown, tone: "c7" });
  return { list, all };
}
const shareList = (view, list, all) => h("ul.parts1", {}, list.map((one) => h("li", {}, h(`i.${one.tone}`, {}), h("span", {}, one.name), h("b", {}, measured(view.measures[0], one.v)), h("small", {}, `${numbers.format(Math.round((1000 * one.v) / all) / 10)}%`))));
/** A piece of a ring, from one share of the way round to another. */
function slice(cx, cy, from, to, outer, inner) {
  const at = (share, r) => { const a = 2 * Math.PI * share - Math.PI / 2; return `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`; };
  const end = to - from >= 1 ? from + 0.99999 : to;
  const far = end - from > 0.5 ? 1 : 0;
  return `M${at(from, outer)}A${outer} ${outer} 0 ${far} 1 ${at(end, outer)}L${at(end, inner)}A${inner} ${inner} 0 ${far} 0 ${at(from, inner)}Z`;
}
const pie = (view) => plain("div.pie", (rows, data) => {
  const { list, all } = slices(view, rows, data);
  if (!list.length) return [];
  let at = 0;
  const svg = s("svg", { viewBox: "0 0 200 200", role: "img", "aria-label": list.map((o) => `${o.name} ${Math.round((100 * o.v) / all)}%`).join(", ") });
  for (const one of list) { const from = at; at += one.v / all; const path = s("path", { class: `slice ${one.tone}`, d: slice(100, 100, from, at, 98, 62) }); path.append(s("title", {}, `${one.name} ${measured(view.measures[0], one.v)}`)); svg.append(path); }
  return [h("div.ring1", {}, svg, h("div", {}, h("span.dim", {}, t.total), h("strong", {}, all >= 1e6 ? short.format(all) : rounded(all), h("small", {}, view.measures[0].unit)))), shareList(view, list, all)];
}, true);
const waffle = (view) => plain("div.pie", (rows, data) => {
  const { list, all } = slices(view, rows, data);
  if (!list.length) return [];
  // A hundred squares, given out so that they add up.
  const cells = list.map((one) => Math.floor((100 * one.v) / all));
  const left = list.map((one, i) => [i, (100 * one.v) / all - cells[i]]).sort((a, b) => b[1] - a[1]);
  for (let i = 0; cells.reduce((a, b) => a + b, 0) < 100; i++) cells[left[i % left.length][0]]++;
  return [h("div.waffle", { role: "img", "aria-label": list.map((o, i) => `${o.name} ${cells[i]}%`).join(", ") }, list.flatMap((one, i) => Array.from({ length: cells[i] }, () => h(`i.${one.tone}`, {})))), shareList(view, list, all)];
}, true);

/** Areas as large as the amounts, and as square as they can be. */
function squares(items, x, y, w, h1) {
  const out = [];
  let left = [...items].sort((a, b) => b.v - a.v);
  let sum = left.reduce((n, o) => n + o.v, 0);
  while (left.length && sum > 0 && w > 0 && h1 > 0) {
    const short = Math.min(w, h1);
    const area = (w * h1) / sum;
    let row = [], best = Infinity;
    for (const one of left) {
      const next = [...row, one];
      const total = next.reduce((n, o) => n + o.v, 0) * area;
      const worst = Math.max(...next.map((o) => { const a = o.v * area; return Math.max((short * short * a) / (total * total), (total * total) / (short * short * a)); }));
      if (worst > best) break;
      [row, best] = [next, worst];
    }
    const total = row.reduce((n, o) => n + o.v, 0);
    const thick = (total * area) / short;
    let at = 0;
    for (const one of row) { const long = (one.v / total) * short; out.push(w >= h1 ? { ...one, x, y: y + at, w: thick, h: long } : { ...one, x: x + at, y, w: long, h: thick }); at += long; }
    if (w >= h1) { x += thick; w -= thick; } else { y += thick; h1 -= thick; }
    left = left.slice(row.length);
    sum -= total;
  }
  return out;
}
/** Figures by two things, one inside the other. */
function nested(view, rows) {
  const [m] = view.measures;
  const all = new Map();
  for (const r of rows) {
    const v = Number(r[m.name] ?? 0);
    if (!(v > 0)) continue;
    const id = place(r[view.by.name]) ?? "";
    if (!all.has(id)) all.set(id, { name: groupName(view, r), raw: r[view.by.name], v: 0, inside: [] });
    const one = all.get(id);
    one.v += v;
    one.inside.push({ name: groupName({ by: view.split }, r), raw: r[view.split.name], v });
  }
  const list = [...all.values()].sort((a, b) => b.v - a.v).slice(0, view.limit);
  list.forEach((one, i) => { one.tone = view.by.options ? tone(view.by, one.raw) : i < 7 ? `c${i}` : "c7"; one.inside.sort((a, b) => b.v - a.v); });
  return { list, all: list.reduce((n, one) => n + one.v, 0) };
}
/** The name in as many lines as there is room for, and the amount below it when it fits. */
const inside = (m) => (o, size) => {
  const room = (o.w - size) / size / 1.05;
  const lines = Math.floor((o.h / size - 0.6) / 1.4);
  if (room < 2 || lines < 1) return null;
  const said = lines > 1 ? fitted(m, o.v, room) : "";
  const most = lines - (said ? 1 : 0);
  // One letter less in each line, since words are not broken anywhere.
  const need = Math.ceil(wideOf(o.name) / Math.max(1, room - (wideOf(o.name) > room ? 1 : 0)));
  return [h("b", { style: `-webkit-line-clamp:${Math.min(most, need)}` }, o.name), said && h("span", {}, said)];
};
const treemap = (view) => {
  const keys = h("div", {});
  const [m] = view.measures;
  const said = inside(m);
  const read = (rows) => {
    const list = view.split ? nested(view, rows).list : rows.filter((r) => Number(r[m.name] ?? 0) > 0).map((r) => ({ name: groupName(view, r), v: r[m.name], tone: "c0" }));
    keys.replaceChildren(...(view.split && list.length ? [keysOf(list.slice(0, 8).map((g) => [g.name, g.tone]))] : []));
    return list;
  };
  return pictured(view, read, (list, width, size) => {
    const height = Math.round(Math.min(460, Math.max(280, width * 0.62)));
    const tiles = view.split ? squares(list, 0, 0, width, height).flatMap((g) => squares(g.inside.map((o) => ({ ...o, tone: g.tone, group: g.name })), g.x + 1, g.y + 1, g.w - 2, g.h - 2)) : squares(list, 0, 0, width, height);
    const high = Math.max(...list.map((o) => o.v)) || 1;
    return h("div.tiles", { style: `height:${height}px` }, tiles.map((o) => h(`div.${o.tone}`, { title: `${o.group ? `${o.group} ` : ""}${o.name} ${measured(m, o.v)}`, style: `left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;--deep:${view.split ? 34 : Math.round(16 + (44 * o.v) / high)}%` }, said(o, size))));
  }, { keys });
};
const sunburst = (view) => plain("div.pie", (rows) => {
  const { list, all } = nested(view, rows);
  if (!list.length) return [];
  const [m] = view.measures;
  const says = h("div", {});
  const say = (name, v) => says.replaceChildren(h("span.dim", {}, name), h("strong", {}, v >= 1e6 ? short.format(v) : rounded(v), h("small", {}, m.unit)));
  const svg = s("svg", { viewBox: "0 0 200 200", role: "img", "aria-label": list.map((o) => `${o.name} ${Math.round((100 * o.v) / all)}%`).join(", ") });
  let at = 0;
  const add = (name, v, from, outer, inner, cls) => { const path = s("path", { class: `slice ${cls}`, d: slice(100, 100, from, from + v / all, outer, inner) }); path.append(s("title", {}, `${name} ${measured(m, v)}`)); for (const kind of ["pointerenter", "pointerdown"]) path.addEventListener(kind, () => say(name, v)); svg.append(path); };
  for (const g of list) {
    add(g.name, g.v, at, 70, 44, g.tone);
    let inner = at;
    g.inside.forEach((o, i) => { add(`${g.name} ${o.name}`, o.v, inner, 98, 71.5, `${g.tone} ${i % 2 ? "pale2" : "pale"}`); inner += o.v / all; });
    at += g.v / all;
  }
  say(t.total, all);
  return [h("div.ring1.two", {}, svg, says), shareList(view, list, all)];
});
const mosaic = (view) => plain("div.mosaic", (rows) => {
  const { view: now, rows: list } = pivoted(view, rows);
  const all = list.reduce((n, r) => n + r.total, 0);
  if (!(all > 0)) return [];
  const tones = now.measures.map((s1, i) => (s1.name === "rest" ? "c7" : `c${i}`));
  return [keysOf(now.measures.map((s1, i) => [s1.label, tones[i]])), h("div", {}, list.filter((r) => r.total > 0).map((r) => h("section", { style: `flex:${r.total} 1 0` }, h("div", {}, now.measures.map((s1, i) => r[s1.name] > 0 && h(`i.${tones[i]}`, { title: `${groupName(view, r)} ${s1.label} ${measured(s1, r[s1.name])}`, style: `flex:${r[s1.name]} 1 0` }, r[s1.name] / r.total > 0.12 && r.total / all > 0.12 && h("span", {}, `${Math.round((100 * r[s1.name]) / r.total)}%`)))), h("b", {}, groupName(view, r, true)), h("small", {}, `${Math.round((100 * r.total) / all)}%`)))), asTable(now, list)];
});

/** Circles beside each other from the middle outwards, each where it is nearest to the middle without touching. */
function packed(radii) {
  const out = [];
  for (const r of radii) {
    if (!out.length) { out.push({ x: 0, y: 0, r }); continue; }
    let best = null;
    for (const c of out) for (let i = 0; i < 36; i++) {
      const a = (i * Math.PI) / 18, d = c.r + r + 2;
      const [x, y] = [c.x + d * Math.cos(a), c.y + d * Math.sin(a)];
      const far = Math.hypot(x, y * 1.15);
      if ((!best || far < best.far) && out.every((o) => Math.hypot(o.x - x, o.y - y) >= o.r + r + 1.5)) best = { x, y, r, far };
    }
    out.push(best);
  }
  return out;
}
const bubbles = (view) => pictured(view, (rows) => rows.filter((r) => Number(r[view.measures[0].name] ?? 0) > 0).map((r) => ({ name: groupName(view, r), v: r[view.measures[0].name] })).sort((a, b) => b.v - a.v), (list, width, size) => {
  const [m] = view.measures;
  const at = packed(list.map((o) => Math.max(7, 100 * Math.sqrt(o.v / list[0].v))));
  const [l, r, a, b] = [Math.min(...at.map((c) => c.x - c.r)), Math.max(...at.map((c) => c.x + c.r)), Math.min(...at.map((c) => c.y - c.r)), Math.max(...at.map((c) => c.y + c.r))];
  const scale = Math.min(width / (r - l), 480 / (b - a), 1.1);
  const svg = svgOf(width, (b - a) * scale + 4, view.title);
  at.forEach((c, i) => {
    const [x, y, radius] = [width / 2 + (c.x - (l + r) / 2) * scale, 2 + (c.y - a) * scale, c.r * scale];
    const g = s("g", {}, s("title", {}, `${list[i].name} ${measured(m, list[i].v)}`), s("circle", { class: "bubble c0", cx: x, cy: y, r: radius }));
    const name = radius > size * 1.2 ? cutTo(list[i].name, (1.85 * radius) / size) : "";
    const said = name && radius > size * 1.7 ? fitted(m, list[i].v, (1.75 * radius) / size) : "";
    if (name) g.append(s("text", { class: "ink strong", x, y: y + (said ? -0.1 : 0.35) * size, "text-anchor": "middle" }, name));
    if (said) g.append(s("text", { class: "ink", x, y: y + size * 1.15, "text-anchor": "middle" }, said));
    svg.append(g);
  });
  return svg;
}, { below: (rows) => asTable(view, rows) });
const words = (view) => plain("div.words", (rows) => {
  const [m] = view.measures;
  const list = rows.map((r) => ({ name: groupName(view, r), v: Number(r[m.name] ?? 0), id: place(r[view.by.name]) })).filter((o) => o.v > 0 && o.id);
  const high = Math.max(...list.map((o) => o.v));
  // The largest in the middle, the others by turns to both sides.
  const order = list.reduce((all, one, i) => (i % 2 ? [...all, one] : [one, ...all]), []);
  return order.map((o) => h("span", { title: `${o.name} ${measured(m, o.v)}`, style: `font-size:${(0.85 + 1.9 * Math.sqrt(o.v / high) ** 1.5).toFixed(2)}em;opacity:${(0.55 + (0.45 * o.v) / high).toFixed(2)}` }, o.name));
});

Object.assign(kinds, { pie, waffle, treemap, sunburst, mosaic, bubbles, words });
css.push(`
.pie{display:flex;flex-wrap:wrap;gap:1em 2em;align-items:center;justify-content:center}.ring1{position:relative;flex:0 1 13em;max-width:100%}.ring1.two{flex-basis:16em}.ring1 svg{width:100%;height:auto}.ring1>div{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;text-align:center}.ring1>div .dim{max-width:6.5em;line-height:1.3}.ring1 strong{font-size:1.4em;line-height:1.3}.two strong{font-size:1.15em}.ring1 small{font-size:.65em;font-weight:500;margin-left:.15em}.slice{fill:currentColor;stroke:var(--card);stroke-width:1.5}.pale{fill-opacity:.55}.pale2{fill-opacity:.38}
.parts1{list-style:none;margin:0;padding:0;flex:1 1 16em;max-width:30em}.parts1 li{display:grid;grid-template-columns:.8em 1fr auto 3.4em;gap:.6em;align-items:center;padding:.35em 0;border-bottom:1px solid var(--line)}.parts1 li:last-child{border:0}.parts1 i{width:.8em;height:.8em;border-radius:3px;background:currentColor}.parts1 b,.parts1 small{text-align:right;font-variant-numeric:tabular-nums}.parts1 small{color:var(--dim);font-size:.875em}
.waffle{display:grid;grid-template-columns:repeat(10,1fr);gap:3px;flex:0 1 14em;aspect-ratio:1}.waffle i{background:currentColor;border-radius:3px}
.tiles{position:relative}.tiles>div{position:absolute;overflow:hidden;padding:.35em .5em;line-height:1.3;background:color-mix(in srgb,currentColor var(--deep),var(--card));border:1px solid var(--card);border-radius:5px}.tiles b,.tiles span{display:block;color:var(--ink);overflow:hidden;font-size:1.05em}.tiles b{display:-webkit-box;-webkit-box-orient:vertical;overflow-wrap:anywhere;word-break:auto-phrase}.tiles span{font-size:1em;opacity:.8;white-space:nowrap}
.mosaic>div{display:flex;gap:2px;height:20em}.mosaic section{display:flex;flex-direction:column;min-width:0;text-align:center;font-size:.8125em}.mosaic section>div{flex:1;display:flex;flex-direction:column;gap:2px;border-radius:6px;overflow:hidden;margin-bottom:.35em}.mosaic i{background:color-mix(in srgb,currentColor 62%,var(--card));display:grid;place-items:center;font-style:normal}.mosaic i span{color:var(--ink)}.mosaic b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.mosaic small{color:var(--dim)}
.bubble{fill:currentColor;fill-opacity:.2;stroke:currentColor;stroke-width:1.5}
.words{display:flex;flex-wrap:wrap;gap:.1em .8em;justify-content:center;align-items:center;text-align:center;padding:.5em 0}.words span{font-weight:650;line-height:1.35;color:color-mix(in srgb,var(--main) 70%,var(--ink))}
`);
