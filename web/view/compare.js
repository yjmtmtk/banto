/* ---- One amount against another ---- */
Object.assign(t, ja ? { goal: "目標", rank: "位", up: "増えた", down: "減った", cum: "累計", classes: ["上位8割", "次の15%", "残り5%"], each: (n) => `1つが${n}` }
  : { goal: "Goal", rank: "", up: "Up", down: "Down", cum: "Running", classes: ["First 80%", "Next 15%", "Last 5%"], each: (n) => `Each is ${n}` });
const amount = (r, m) => Number(r?.[m.name] ?? 0);
const signed = (m, v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${measured(m, Math.abs(v))}`;
const part = (v, all) => (all ? `${numbers.format(Math.round((1000 * v) / all) / 10)}%` : "–");

const gauge = (view) => plain("div.gauge", (rows) => {
  const [m] = view.measures;
  const value = amount(rows[0], m);
  const goal = typeof view.goal === "number" ? view.goal : rows[0]?.[view.goal];
  const share = goal > 0 ? value / goal : 0;
  const arc = (to) => { const a = Math.PI * (1 - Math.min(1, Math.max(0, to))); return `M10 100A90 90 0 0 1 ${100 + 90 * Math.cos(a)} ${100 - 90 * Math.sin(a)}`; };
  const svg = s("svg", { viewBox: "0 0 200 112", role: "img", "aria-label": `${percent(share)}` }, s("path", { class: "ring back", d: arc(1) }), ...(share > 0 ? [s("path", { class: `ring ${share >= 1 ? "c2" : "c0"}`, d: arc(share) })] : []));
  return [svg, h("div.middle", {}, h("strong", {}, percent(share)), h("b", {}, measured(m, value)), h("span.dim", {}, `${t.goal} ${measured(m, goal)}`))];
});

/** Both on one scale: bars from nothing, dots from a little below the smallest, or else a gap between large amounts could not be seen. */
const pair = (view, rows, free) => { const all = rows.flatMap((r) => view.measures.map((m) => amount(r, m))); const high = Math.max(0, ...all) || 1; const low = free ? Math.max(0, Math.min(...all) - (high - Math.min(...all)) * 0.12) : 0; return (v) => (100 * Math.max(0, v - low)) / (high - low); };
const dumbbell = (view) => plain("div.bars", (rows) => {
  const x = pair(view, rows, true);
  const [a, b] = view.measures;
  return rows.length ? [keysOf([[measureName(a), "c7"], [measureName(b), "c0"]]), ...rows.map((r) => {
    const [p, q] = [x(amount(r, a)), x(amount(r, b))];
    return h("div", {}, h("span", {}, groupName(view, r)), h("b", {}, h("small", {}, `${measured(a, r[a.name])} → `), measured(b, r[b.name])), h("i.rail", {}, h("u", { style: `left:${Math.min(p, q)}%;width:${Math.abs(p - q)}%` }), h("s.c7", { style: `left:${p}%` }), h("s.c0", { style: `left:${q}%` })));
  })] : [];
});
const targets = (view) => plain("div.bars", (rows) => {
  const x = pair(view, rows);
  const [a, b] = view.measures;
  return rows.length ? [keysOf([[measureName(a), "c0"], [measureName(b), "c7"]]), ...rows.map((r) => {
    const [is, should] = [amount(r, a), amount(r, b)];
    return h("div", {}, h("span", {}, groupName(view, r)), h("b", {}, measured(a, is), h("small", {}, `/ ${measured(b, should)}`), should > 0 && h("small", {}, percent(is / should))), h("i.meter.target", {}, h(`u${should > 0 && is >= should ? ".c2" : ""}`, { style: `width:${x(is)}%` }), h("s", { style: `left:${x(should)}%` })));
  })] : [];
});

/** What there was then and is now, for everything that is in either. */
function changes(view, rows, data) {
  const [m] = view.measures;
  const all = new Map();
  for (const [list, key] of [[data[view.than.key] ?? [], "was"], [rows, "now"]]) for (const r of list) { const id = place(r[view.by.name]) ?? ""; const one = all.get(id) ?? { r, was: 0, now: 0 }; one[key] = amount(r, m); all.set(id, one); }
  return [...all.values()].map((one) => ({ ...one, by: one.now - one.was, name: groupName(view, one.r) }));
}
const movers = (view) => plain("div.rows3.movers", (rows, data) => {
  const [m] = view.measures;
  const all = changes(view, rows, data).filter((c) => c.by);
  const few = all.sort((a, b) => Math.abs(b.by) - Math.abs(a.by)).slice(0, view.limit).sort((a, b) => b.by - a.by);
  const high = Math.max(...few.map((c) => Math.abs(c.by))) || 1;
  return few.map((c) => h("div", {}, h("span", {}, c.name), h("i", {}, h(`u${c.by < 0 ? ".minus" : ""}`, { style: `width:${(50 * Math.abs(c.by)) / high}%` })), h("b", {}, signed(m, c.by), h("small", {}, `${view.than.label} ${measured(m, c.was)}`))));
});
const slope = (view) => pictured(view, (rows, _, data) => changes(view, rows, data).sort((a, b) => b.now - a.now).slice(0, view.limit), (list, width, size) => {
  const [m] = view.measures;
  const all = list.flatMap((c) => [c.was, c.now]);
  const [low, high] = [Math.min(...all) * 0.9, Math.max(...all) || 1];
  const height = Math.max(180, list.length * size * 2.6);
  const y = (v) => size * 2.4 + (height - size * 3.4) * (1 - (v - low) / (high - low || 1));
  // Names that would lie on each other move apart.
  const spread = (key) => { let last = -Infinity; return new Map([...list].sort((a, b) => b[key] - a[key]).map((c) => [c, (last = Math.max(y(c[key]), last + size * 1.35))])); };
  const [left, right] = [spread("was"), spread("now")];
  // Then a short line leads from each to its dot.
  const lead = size * (list.some((c) => left.get(c) - y(c.was) > 3 || right.get(c) - y(c.now) > 3) ? 1.6 : 0.3);
  const values = Math.max(...list.map((c) => wideOf(measured(m, c.was)))) * size + 4;
  const side = Math.min(width * 0.47, Math.max(...list.map((c) => wideOf(`${c.name} ${measured(m, c.now)}`))) * size + 8);
  const [from, to] = [values + lead + 6, width - side - lead - 6];
  const svg = svgOf(width, height, view.title);
  svg.append(s("text", wideOf(view.than.label) * size > values ? { x: 0, y: size } : { x: values, y: size, "text-anchor": "end" }, cutTo(view.than.label, (width - side) / size - 1)), s("text", { x: width - side, y: size }, view.now ?? (ja ? "今" : "Now")));
  for (const c of list) {
    const tone = c.by < 0 ? "down" : "c0";
    const [was, now] = [measured(m, c.was), measured(m, c.now)];
    svg.append(s("path", { class: `stroke ${tone}`, d: `M${from} ${y(c.was)}L${to} ${y(c.now)}`, pathLength: 1 }),
      ...[[from, y(c.was), values + 3, left.get(c)], [to, y(c.now), width - side - 3, right.get(c)]].flatMap(([dot, at, end, name]) => [s("path", { class: "lead1", d: `M${dot} ${at}L${end} ${name}` }), s("circle", { class: `spot1 ${tone}`, r: 4, cx: dot, cy: at })]),
      s("text", { x: values, y: left.get(c) + size * 0.35, "text-anchor": "end" }, was), s("text", { class: "ink", x: width - side, y: right.get(c) + size * 0.35 }, `${cutTo(c.name, side / size - wideOf(now) - 0.6)} ${now}`));
  }
  svg.setAttribute("height", Math.max(height, ...left.values(), ...right.values()) + size);
  svg.removeAttribute("viewBox");
  return svg;
});

const podium = (view) => plain("div.podium", (rows) => {
  const [m] = view.measures;
  const [one, two, three, ...others] = rows;
  const step = (r, n) => r && h(`div.n${n}`, {}, h("b", {}, groupName(view, r)), h("span", {}, measured(m, r[m.name])), h("i", {}, String(n)));
  return rows.length ? [h("div.steps", {}, step(two, 2), step(one, 1), step(three, 3)), others.length > 0 && ranking(others.map((r) => [groupName(view, r), measured(m, r[m.name])]), 4)] : [];
});

const pareto = (view) => plain("div.bars", (rows, data) => {
  const [m] = view.measures;
  const all = amount(data[view.whole]?.[0], m) || rows.reduce((n, r) => n + amount(r, m), 0);
  const high = Math.max(...rows.map((r) => amount(r, m))) || 1;
  let sum = 0;
  return rows.length ? [keysOf(t.classes.map((name, i) => [`${"ABC"[i]} ${name}`, ["c0", "c3", "c7"][i]])), ...rows.map((r) => {
    const before = sum / all;
    sum += amount(r, m);
    const i = before < 0.8 ? 0 : before < 0.95 ? 1 : 2;
    return h("div", {}, h("span", {}, h(`span.class.${["c0", "c3", "c7"][i]}`, {}, h("span", {}, "ABC"[i])), groupName(view, r)), h("b", {}, measured(m, r[m.name]), h("small", {}, `${t.cum} ${part(sum, all)}`)), h("i", {}, h(`u.${["c0", "c3", "c7"][i]}`, { style: `width:${(100 * amount(r, m)) / high}%` })));
  })] : [];
});

/** In the order of a select, or by name. */
const inOrder = (view, rows) => rows.sort(view.by.options ? (a, b) => view.by.options.indexOf(a[view.by.name]) - view.by.options.indexOf(b[view.by.name]) : (a, b) => groupName(view, a).localeCompare(groupName(view, b), lang, { numeric: true }));

function radar(view) {
  let now = view, rows = [];
  const keys = h("div", {});
  const { el, again } = sized((box, width, size) => {
    const angle = (i) => (2 * Math.PI * i) / rows.length - Math.PI / 2;
    const names = rows.map((r) => cutTo(groupName(view, r, true), (width * 0.3) / size));
    // As large as the names on both sides leave room for.
    const radius = Math.max(60, Math.min(190, ...names.map((name, i) => { const c = Math.abs(Math.cos(angle(i))); return c < 0.05 ? 190 : (width / 2 - wideOf(name) * size) / c - size * 1.1; })));
    const deep = Math.max(...rows.map((_, i) => Math.sin(angle(i))));
    const [cx, cy] = [width / 2, radius + size * 2];
    const most = Math.max(0, ...rows.flatMap((r) => now.measures.map((m) => amount(r, m)))) || 1;
    const round = steps(0, most).at(-1);
    const high = round > most * 1.25 ? Number((most * 1.05).toPrecision(2)) : round;
    const at = (i, v) => [cx + radius * v * Math.cos(angle(i)), cy + radius * v * Math.sin(angle(i))];
    const svg = svgOf(width, cy + radius * deep + size * 2, view.title);
    const shape = (of) => `M${rows.map((r, i) => at(i, of(r)).map((n) => n.toFixed(1)).join(" ")).join("L")}Z`;
    for (const ring of [0.25, 0.5, 0.75, 1]) svg.append(s("path", { class: "web", d: shape(() => ring) }));
    names.forEach((name, i) => { const [x, y] = at(i, 1); const [tx, ty] = at(i, 1 + (size * 1.1) / radius); svg.append(s("line", { class: "grid", x1: cx, y1: cy, x2: x, y2: y }), s("text", { class: "ink", x: tx, y: ty + size * 0.35, "text-anchor": Math.abs(tx - cx) < 4 ? "middle" : tx > cx ? "start" : "end" }, name)); });
    now.measures.forEach((m, i) => svg.append(s("path", { class: `shape c${i}`, d: shape((r) => amount(r, m) / high) })));
    svg.append(s("text", { class: "halo", x: cx + 4, y: cy - radius + size * 1.1 }, numbers.format(high)));
    box.replaceChildren(svg);
  });
  const below = h("div", {});
  return { el: h("div.radar", {}, keys, el, below), show(data) {
    const cut = view.split && pivoted(view, data);
    [now, rows] = cut ? [{ ...cut.view, measures: cut.view.measures.slice(0, 3) }, cut.rows] : [view, data];
    rows = inOrder(view, [...rows]);
    keys.replaceChildren(...(cut ? [keysOf(now.measures.map((m, i) => [m.label, `c${i}`]))] : []));
    below.replaceChildren(rows.length ? asTable(now, rows) : h("p.dim", {}, t.none));
    el.hidden = rows.length < 3;
    again();
  } };
}

/** One side of a middle and the other. */
const pyramid = (view) => plain("div.pyramid", (data) => {
  const { view: now, rows } = pivoted(view, data);
  const [a, b] = now.measures;
  if (!rows.length || !b) return rows.length ? [asTable(now, rows)] : [];
  inOrder(view, rows).reverse();
  const high = Math.max(...rows.flatMap((r) => [amount(r, a), amount(r, b)])) || 1;
  const side = (r, m, tone) => h("i", {}, h("small", {}, amount(r, m) ? rounded(amount(r, m)) : ""), h(`u.${tone}`, { style: `width:${(76 * amount(r, m)) / high}%` }));
  return [keysOf([[a.label, "c0"], [b.label, "c1"]]), ...rows.map((r) => h("div", {}, side(r, a, "c0"), h("span", {}, groupName(view, r, true)), side(r, b, "c1")))];
});

/** From one end of a scale to the other. An odd one in the middle belongs to neither. */
const leaning = (n) => Array.from({ length: n }, (_, i) => { const d = (i - (n - 1) / 2) / ((n - 1) / 2 || 1); return d === 0 ? "var(--mid)" : `color-mix(in oklab,${d < 0 ? "var(--alert)" : "var(--main)"} ${Math.round(35 + 65 * Math.abs(d))}%,var(--card))`; });
const likert = (view) => plain("div.likert", (data) => {
  const { view: now, rows } = pivoted({ ...view, series: 9 }, data);
  if (!rows.length) return [];
  if (view.by.options) inOrder(view, rows);
  const paint = leaning(now.measures.length);
  const middle = (now.measures.length - 1) / 2;
  const left = (r) => now.measures.reduce((n, m, i) => n + (i < middle ? 1 : i === middle ? 0.5 : 0) * amount(r, m), 0) / r.total;
  const [low, high] = [Math.max(...rows.map(left)), Math.max(...rows.map((r) => 1 - left(r)))];
  return [h("p.keys", {}, now.measures.map((m, i) => h("span", {}, h("i", { style: `background:${paint[i]}` }), m.label))), ...rows.map((r) => h("div", {}, h("span", {}, groupName(view, r)), h("i", { style: `margin-left:${(100 * (low - left(r))) / (low + high)}%;width:${100 / (low + high)}%` }, now.measures.map((m, i) => amount(r, m) > 0 && h(`u${Math.abs(i - middle) > middle * 0.7 ? ".deep" : ""}`, { title: `${m.label} ${part(amount(r, m), r.total)}`, style: `width:${(100 * amount(r, m)) / r.total}%;background:${paint[i]}` }, amount(r, m) / r.total > 0.1 && `${Math.round((100 * amount(r, m)) / r.total)}%`)))))];
});

const pictogram = (view) => plain("div.pictogram", (rows) => {
  const [m] = view.measures;
  const high = Math.max(...rows.map((r) => amount(r, m)));
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, high / 10)));
  const step = view.step ?? [1, 2, 5, 10].map((n) => n * ten).find((n) => high / n <= 12) ?? 1;
  return rows.length ? [...rows.map((r) => {
    const n = Math.min(100, amount(r, m) / step);
    return h("div", {}, h("span", {}, groupName(view, r)), h("b", {}, measured(m, r[m.name])), h("i", { "aria-hidden": "true" }, Array.from({ length: Math.ceil(n - 0.05) }, (_, i) => h("s", { style: n - i < 0.95 ? `clip-path:inset(0 ${Math.round(100 * (1 - (n - i)))}% 0 0)` : null }, view.icon))));
  }), h("p.dim", {}, `${view.icon} ${t.each(measured(m, step))}`)] : [];
});

const waterfall = (view) => plain("div.bars.fall", (rows, data) => {
  const [m] = view.measures;
  let list = view.by ? rows.map((r) => ({ name: groupName(view, r), v: amount(r, m), m })) : view.measures.map((one) => ({ name: measureName(one), v: amount(rows[0], one), m: one }));
  if (view.by?.options) list = under(view.by, rows).map((g) => ({ name: g.name, v: amount(g.rows[0], m), m }));
  const all = view.by ? amount(data[view.whole]?.[0], m) : list.reduce((n, one) => n + one.v, 0);
  const rest = all - list.reduce((n, one) => n + one.v, 0);
  if (Math.abs(rest) > 1e-6 && view.by) list.push({ name: t.other, v: rest, m });
  if (!rows.length || !list.length) return [];
  let sum = 0;
  const steps = list.map((one) => { const from = sum; sum += one.v; return { ...one, from, to: sum }; });
  const [low, high] = [Math.min(0, ...steps.map((o) => o.to)), Math.max(0, ...steps.map((o) => o.to))];
  const x = (v) => (100 * (v - low)) / (high - low || 1);
  const row = (name, m, from, to, tone, said) => h("div", {}, h("span", {}, name), h("b", {}, said), h("i", {}, h(`u${tone}`, { style: `margin-left:${x(Math.min(from, to))}%;width:${Math.abs(x(to) - x(from))}%` })));
  return [...steps.map((o) => row(o.name, o.m, o.from, o.to, o.v < 0 ? ".minus" : "", signed(o.m, o.v))), h("div.sum", {}, ...row(t.total, m, 0, sum, ".c7", measured(m, sum)).childNodes)];
});

Object.assign(kinds, { gauge, dumbbell, targets, movers, slope, podium, pareto, radar, pyramid, likert, pictogram, waterfall });
css.push(`
.gauge>div:first-child,.gauge{max-width:20em;margin:auto;position:relative}.gauge svg{width:100%;height:auto}.ring{fill:none;stroke:currentColor;stroke-width:18}.ring.back{stroke:color-mix(in srgb,var(--ink) 9%,transparent)}.middle{display:flex;flex-direction:column;align-items:center;margin-top:-4.6em}.middle strong{font-size:2.4em;line-height:1.1;letter-spacing:-.02em}
.bars .target{overflow:visible;position:relative}.target u.c2{background:currentColor}.target s{position:absolute;top:-4px;bottom:-4px;width:3px;margin-left:-1.5px;background:var(--ink);border-radius:2px}
.lead1{stroke:var(--dim);opacity:.6}.movers>div{padding:.45em 0}.movers i{height:12px;background:linear-gradient(var(--dim),var(--dim)) center/1px 100% no-repeat}.movers u{display:block;height:100%;margin-left:50%;background:var(--main);border-radius:0 4px 4px 0}.movers u.minus{margin-left:auto;margin-right:50%;background:var(--alert);border-radius:4px 0 0 4px}
.podium .steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.4em;align-items:end;text-align:center;max-width:34em;margin:auto}.steps>div{display:flex;flex-direction:column;gap:.1em}.steps b{overflow-wrap:anywhere;line-height:1.35}.steps span{font-size:.875em;color:var(--dim);font-variant-numeric:tabular-nums}.steps i{font-style:normal;font-size:1.75em;font-weight:700;border-radius:10px 10px 0 0;display:grid;place-items:center;background:color-mix(in srgb,var(--main) 22%,var(--card));margin-top:.2em}.n1 i{height:3.6em;background:var(--main);color:var(--on-main)}.n2 i{height:2.5em}.n3 i{height:1.8em}.podium ol{border-top:1px solid var(--line);padding-top:.5em}
.class{display:inline-grid;place-content:center;line-height:1;width:1.5em;height:1.5em;border-radius:50%;border:2px solid currentColor;font-size:.8125em;font-weight:700;margin-right:.6em}.class span{color:var(--ink)}.bars u[class^=c]{background:currentColor}
.web{fill:none;stroke:var(--line)}.shape{fill:currentColor;fill-opacity:.16;stroke:currentColor;stroke-width:2;stroke-linejoin:round}
.pyramid>div{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:.6em;align-items:center;padding:.12em 0}.pyramid>div>span{min-width:4em;text-align:center;font-size:.875em}.pyramid>div>i{display:flex;align-items:center;gap:.4em;height:1.35em}.pyramid u{height:100%;background:currentColor;border-radius:0 4px 4px 0;order:-1}.pyramid>div>i:first-child{justify-content:flex-end}.pyramid>div>i:first-child u{order:1;border-radius:4px 0 0 4px}.pyramid small{font-style:normal;color:var(--dim)}
.likert{--mid:color-mix(in srgb,var(--ink) 16%,var(--card))}.likert>div{padding:.35em 0}.likert i{display:flex;gap:2px;height:1.75em;margin-top:.15em}.likert u{display:grid;place-items:center;text-decoration:none;font-size:.75em;font-style:normal;overflow:hidden}.likert u.deep{color:var(--card)}.likert u:first-child{border-radius:5px 0 0 5px}.likert u:last-child{border-radius:0 5px 5px 0}.likert .keys i{height:.8em;margin:0}
.pictogram>div{display:flex;flex-wrap:wrap;gap:.1em .75em;padding:.35em 0}.pictogram b{margin-left:auto;font-variant-numeric:tabular-nums}.pictogram i{flex:0 0 100%;font-style:normal;font-size:1.35em;line-height:1.3;letter-spacing:.05em;color:var(--main)}.pictogram s{text-decoration:none;display:inline-block}
.fall u{border-radius:3px!important}.fall .sum{border-top:1px solid var(--line);padding-top:.7em}
`);
