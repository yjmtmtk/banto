/* ---- Steps, and what goes where ---- */
Object.assign(t, ja ? { reach: "前の段階から", whole: "はじめから" } : { reach: "of the step before", whole: "of the first" });

/** Whoever is at a later step has been through the ones before it. */
const funnel = (view) => plain("div.funnel", (rows) => {
  const [m] = view.measures;
  const known = new Map(rows.map((r) => [r[view.by.name], Number(r[m.name] ?? 0)]));
  let sum = 0;
  const reached = [...view.steps].reverse().map((o) => (sum += known.get(o) ?? 0)).reverse();
  if (!sum) return [];
  return [...view.steps.map((o, i) => h("div", {}, i > 0 && h("p.dim", {}, "↓ ", h("b", {}, reached[i - 1] ? percent(reached[i] / reached[i - 1]) : "–")), h("i", { style: `width:${Math.max(2, (100 * reached[i]) / reached[0])}%;opacity:${1 - (0.55 * i) / view.steps.length}` }), h("strong", {}, text(view.by, o)), h("span", {}, measured(m, reached[i]), i > 0 && h("small", {}, ` ${percent(reached[i] / reached[0])}`))))];
});

function sankey(view) {
  const [m] = view.measures;
  let list = [];
  const { el, again } = sized((box, width, size) => {
    const side = (by, few) => {
      const all = new Map();
      for (const r of list) { const id = place(r[by.name]) ?? ""; const one = all.get(id) ?? { id, name: groupName({ by }, r), v: 0 }; one.v += r[m.name]; all.set(id, one); }
      const order = [...all.values()].sort((a, b) => b.v - a.v);
      if (order.length <= few) return { nodes: order, of: (r) => all.get(place(r[by.name]) ?? "") };
      const rest = { id: null, name: t.other, v: order.slice(few - 1).reduce((n, o) => n + o.v, 0) };
      const nodes = [...order.slice(0, few - 1), rest];
      return { nodes, of: (r) => { const one = all.get(place(r[by.name]) ?? ""); return nodes.includes(one) ? one : rest; } };
    };
    const [a, b] = [side(view.by, 8), side(view.across, 12)];
    const most = Math.max(a.nodes.length, b.nodes.length);
    const height = Math.max(260, most * size * 3);
    const all = list.reduce((n, r) => n + r[m.name], 0);
    const gap = size * 1.1;
    const scale = (height - gap * (most - 1)) / all;
    for (const { nodes } of [a, b]) { let y = (height - (all * scale + gap * (nodes.length - 1))) / 2; for (const o of nodes) { o.y = y; o.at = y; y += o.v * scale + gap; } }
    const links = new Map();
    for (const r of list) { const [p, q] = [a.of(r), b.of(r)]; const key = `${a.nodes.indexOf(p)} ${b.nodes.indexOf(q)}`; const one = links.get(key) ?? { p, q, v: 0 }; one.v += r[m.name]; links.set(key, one); }
    const svg = svgOf(width, height, view.title);
    const [x1, x2] = [10, width - 10];
    const color = (o) => (o.id === null ? "c7" : view.by.options ? tone(view.by, o.id) : `c${Math.min(7, a.nodes.indexOf(o))}`);
    for (const o of [...links.values()].sort((l, n) => l.p.y - n.p.y || l.q.y - n.q.y)) {
      const w = o.v * scale;
      const [y1, y2] = [o.p.at + w / 2, (o.q.at += w) - w / 2];
      o.p.at += w;
      const path = s("path", { class: `stream ${color(o.p)}`, d: `M${x1} ${y1}C${width / 2} ${y1} ${width / 2} ${y2} ${x2} ${y2}`, "stroke-width": Math.max(1, w) });
      path.append(s("title", {}, `${o.p.name} → ${o.q.name}  ${measured(m, o.v)}`));
      svg.append(path);
    }
    const label = (o, x, anchor, room) => { const said = measured(m, o.v); return [s("text", { class: "ink halo strong", x, y: o.y + (o.v * scale) / 2 - (o.v * scale > size * 2.4 ? size * 0.15 : -size * 0.35), "text-anchor": anchor }, cutTo(o.name, room)), ...(o.v * scale > size * 2.4 ? [s("text", { class: "halo", x, y: o.y + (o.v * scale) / 2 + size * 1.1, "text-anchor": anchor }, said)] : [])]; };
    const room = width / 2 / size - 2;
    for (const o of a.nodes) svg.append(s("rect", { class: `node ${color(o)}`, x: 0, y: o.y, width: 10, height: Math.max(1, o.v * scale), rx: 2 }), ...label(o, 16, "start", room));
    for (const o of b.nodes) svg.append(s("rect", { class: "node c7", x: width - 10, y: o.y, width: 10, height: Math.max(1, o.v * scale), rx: 2 }), ...label(o, width - 16, "end", room));
    box.replaceChildren(svg);
  });
  const note = h("p.dim", {});
  return { el: h("div", {}, el, note), show(rows, more) { list = rows.filter((r) => r[m.name] > 0); el.hidden = !list.length; note.textContent = !list.length ? t.none : more ? t.rest : ""; if (list.length) again(); } };
}

const NODES_MAX = 300;
/** Each comes right of whatever has to be done before it. */
function flow(view) {
  const { pick, el } = pickable(view);
  const frame = h("div.scroll", { tabIndex: 0 });
  el.prepend(h("div", {}, legendOf(view)), frame);
  const part = complete(view, "div", (all) => {
    const rows = all.slice(0, NODES_MAX);
    if (!rows.length) return frame.replaceChildren(), [];
    const nodes = new Map(rows.map((r) => [r.id, { r, before: [r[view.after] ?? []].flat().map(place) }]));
    for (const o of nodes.values()) o.before = o.before.map((id) => nodes.get(id)).filter(Boolean);
    // What goes round in a circle is cut where it closes.
    const layer = (o, way = new Set()) => { if (o.layer !== undefined) return o.layer; if (way.has(o)) return -1; way.add(o); const at = 1 + Math.max(-1, ...o.before.map((p) => layer(p, way))); way.delete(o); return (o.layer = at); };
    const layers = [];
    const waited = new Set([...nodes.values()].flatMap((o) => o.before));
    const loose = [...nodes.values()].filter((o) => !o.before.length && !waited.has(o));
    for (const o of nodes.values()) if (!loose.includes(o)) (layers[layer(o)] ??= []).push(o);
    layers.forEach((list, i) => { if (i) list.sort((a, b) => mean(a) - mean(b)); list.forEach((o, n) => (o.at = n)); });
    function mean(o) { const known = o.before.filter((p) => p.at !== undefined); return known.length ? known.reduce((n, p) => n + p.at, 0) / known.length : 99; }
    const [w, high, gapX, gapY] = [11, 3.6, 2.6, 0.8];
    const deep = Math.max(1, ...layers.map((l) => l.length));
    const place1 = (o) => [o.layer * (w + gapX), (o.at + (deep - layers[o.layer].length) / 2) * (high + gapY)];
    const box = (o, at) => h(`button.node1.${view.color ? hue(view, o.r) : "c0"}`, { type: "button", style: at && `left:${at[0]}em;top:${at[1]}em`, ...opens(pick, o.r) }, h("b", {}, titleOf(view, o.r)), view.fields.slice(1).map((f) => { const said = text(f, o.r[f.name]); return said && h("small", {}, said); }));
    const [wide, tall] = [layers.length * (w + gapX) - gapX, deep * (high + gapY) - gapY];
    const lines = s("svg", { viewBox: `0 0 ${wide} ${tall}`, "aria-hidden": "true" });
    for (const list of layers) for (const o of list) for (const p of o.before) {
      if (p.layer >= o.layer) continue;
      const [[a, b], [c, d]] = [place1(p), place1(o)];
      const [x1, y1, x2, y2] = [a + w, b + high / 2, c, d + high / 2];
      lines.append(s("path", { class: "arrow", "vector-effect": "non-scaling-stroke", d: `M${x1} ${y1}C${x1 + gapX * 0.6} ${y1} ${x2 - gapX * 0.6} ${y2} ${x2 - 0.1} ${y2}m-.4 -.32l.4 .32l-.4 .32` }));
    }
    frame.replaceChildren(...[layers.length > 0 && h("div.net", { style: `width:${wide}em;height:${tall}em` }, lines, layers.flat().map((o) => box(o, place1(o)))), loose.length > 0 && h("div.loose", {}, loose.map((o) => box(o)))].filter(Boolean));
    pick.mark();
    return [h("span", {})];
  });
  return { ...part, el: h("div", {}, el, part.el) };
}

Object.assign(kinds, { funnel, sankey, flow });
css.push(`
.funnel{text-align:center}.funnel>div{position:relative}.funnel p{margin:.3em 0}.funnel i{display:block;height:2.8em;margin:auto;background:var(--main);border-radius:8px;opacity:1}.funnel strong,.funnel span{display:block;line-height:1.5}.funnel strong{margin-top:.25em}.funnel small{color:var(--dim)}
.stream{fill:none;stroke:currentColor;opacity:.32}.stream:hover{opacity:.6}
.net{position:relative}.net svg{position:absolute;inset:0;width:100%;height:100%}.arrow{fill:none;stroke:var(--dim);stroke-width:1.5}.node1{position:absolute;width:11em;height:3.6em;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;gap:0;overflow:hidden;padding:.2em .6em;text-align:left;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 50%,var(--card));border-left:4px solid currentColor;background:color-mix(in srgb,currentColor 10%,var(--card));line-height:1.35;font-weight:400;min-height:0}.node1>*{color:var(--ink);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.node1 b{font-size:.9375em;font-weight:600}.node1 small{font-size:.8125em;opacity:.75}.node1[aria-pressed=true]{outline:2px solid currentColor}
.loose{display:flex;flex-wrap:wrap;gap:.6em;margin-top:1em}.loose .node1{position:static}
`);
