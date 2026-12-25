/* ---- How numbers are spread ---- */
Object.assign(t, ja ? { middle: "中央値", n: (n) => `${n}件` } : { middle: "Median", n: (n) => `${n}` });

const histogram = (asked) => chart(asked, (view, rows) => {
  const [m] = view.measures;
  const known = new Map(rows.filter((r) => typeof r[view.by.name] === "number").map((r) => [r[view.by.name], r[m.name]]));
  if (!known.size) return { view, rows: [] };
  const [low, high] = [Math.min(...known.keys()), Math.max(...known.keys())];
  const from = (i) => numbers.format(Number((i * view.step).toPrecision(12)));
  return {
    view: { ...view, together: true, names: (v, brief) => (brief ? from(v) : `${from(v)}${ja ? "以上" : " to "}${from(v + 1)}${ja ? "未満" : ""}`) },
    // The last ones, when something far away would make a thousand empty columns.
    rows: Array.from({ length: Math.min(200, high - low + 1) }, (_, i) => ({ [view.by.name]: low + i, [m.name]: known.get(low + i) ?? 0 })),
  };
});

const numbersOf = (view, rows) => under(view.by, rows.filter((r) => typeof r[view.value] === "number")).filter((g) => g.rows.length);
const ordered = (groups, value) => (groups.some((g) => g.tone) ? groups : groups.sort((a, b) => value(b) - value(a))).slice(0, 40);
const quantile = (list, share) => { const at = (list.length - 1) * share; const low = Math.floor(at); return list[low] + (list[Math.min(low + 1, list.length - 1)] - list[low]) * (at - low); };
const boxes = (view) => complete(view, "div.bars.boxes", (rows) => {
  const m = { unit: view.unit };
  const groups = numbersOf(view, rows).map((g) => {
    const list = g.rows.map((r) => r[view.value]).sort((a, b) => a - b);
    const [q1, q2, q3] = [0.25, 0.5, 0.75].map((q) => quantile(list, q));
    const far = 1.5 * (q3 - q1);
    const inside = list.filter((v) => v >= q1 - far && v <= q3 + far);
    return { ...g, list, q1, q2, q3, low: inside[0], high: inside.at(-1), out: [...new Set(list.filter((v) => v < q1 - far || v > q3 + far))].slice(0, 60) };
  });
  if (!groups.length) return [];
  const all = groups.flatMap((g) => [g.list[0], g.list.at(-1)]);
  const ticks = steps(Math.min(...all), Math.max(...all));
  const x = (v) => (100 * (v - ticks[0])) / (ticks.at(-1) - ticks[0]);
  return [...ordered(groups, (g) => g.q2).map((g) => h("div", {}, h("span", {}, g.name || labelOf({ name: view.value, label: view.all.find((f) => f.name === view.value)?.label })), h("b", {}, h("small", {}, `${t.middle} `), measured(m, Number(g.q2.toPrecision(12))), h("small", {}, t.n(numbers.format(g.list.length)))),
    h("i.rail", { title: [g.low, g.q1, g.q2, g.q3, g.high].map(rounded).join("  ") }, h("em", { style: `left:${x(g.low)}%;width:${x(g.high) - x(g.low)}%` }), h("u", { style: `left:${x(g.q1)}%;width:${Math.max(0.5, x(g.q3) - x(g.q1))}%` }), h("s", { style: `left:${x(g.q2)}%` }), g.out.map((v) => h("q", { style: `left:${x(v)}%` }))))),
  h("div.scale", { "aria-hidden": "true" }, alongAxis(ticks).map((said, i) => h("span", { style: `left:${x(ticks[i])}%` }, said)))];
});

const strip = (view) => whole(view, pictured(view, (rows) => ordered(numbersOf(view, rows), (g) => g.rows.reduce((n, r) => n + r[view.value], 0) / g.rows.length), (groups, width, size, pick) => {
  const all = groups.flatMap((g) => g.rows.map((r) => r[view.value]));
  const ticks = steps(Math.min(...all), Math.max(...all));
  const r = all.length > 400 ? 3 : 5;
  const x = (v) => 10 + ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (width - 20);
  const svg = svgOf(width, 10, view.title);
  let top = 0;
  const dots = [];
  for (const g of groups) {
    // A dot that would lie on another goes above or below it.
    const lanes = new Map();
    const at = g.rows.map((row) => [row, x(row[view.value])]).sort((a, b) => a[1] - b[1]).map(([row, px]) => {
      let lane = 0;
      for (let n = 0; n < 13; n++) { lane = n % 2 ? (n + 1) / 2 : -n / 2; if (!(px - (lanes.get(lane) ?? -99) < r * 2 + 0.5)) break; }
      lanes.set(lane, px);
      return [row, px, lane];
    });
    const deep = Math.max(1, ...at.map(([, , lane]) => Math.abs(lane)));
    const middle = top + (g.name ? size * 1.7 : 0) + (deep + 1) * r * 2;
    if (g.name) dots.push(s("text", { class: "ink", x: 0, y: top + size * 1.1 }, g.name), s("text", { x: width, y: top + size * 1.1, "text-anchor": "end" }, t.n(numbers.format(g.rows.length))));
    for (const [row, px, lane] of at) { const dot = s("circle", { class: "mote c0", r, cx: px, cy: middle + lane * r * 2, "data-id": row.id }, s("title", {}, `${titleOf(view, row)} ${measured({ unit: view.unit }, row[view.value])}`)); dot.addEventListener("click", (e) => pick.press(row, e.currentTarget)); dots.push(dot); }
    top = middle + (deep + 1) * r * 2 + size * 0.5;
  }
  alongAxis(ticks).forEach((said, i) => { const at = x(ticks[i]); svg.append(s("line", { class: "grid", x1: at, x2: at, y1: 0, y2: top }), s("text", { x: at, y: top + size * 1.2, "text-anchor": i ? (i === ticks.length - 1 ? "end" : "middle") : "start" }, said)); });
  svg.append(...dots);
  svg.setAttribute("height", top + size * 1.6);
  svg.removeAttribute("viewBox");
  return svg;
}, { pick: pickable(view) }));

const scatter = (view) => whole(view, pictured(view, (rows) => rows.filter((r) => typeof r[view.x.name] === "number" && typeof r[view.y.name] === "number"), (rows, width, size, pick) => {
  const height = Math.round(Math.min(460, Math.max(280, width * 0.62)));
  const [xs, ys] = [view.x, view.y].map((f) => rows.map((r) => r[f.name]));
  const [tx, ty] = [xs, ys].map((v) => { const [low, high] = [Math.min(...v), Math.max(...v)]; return steps(low > 0 && low < high * 0.4 ? 0 : low, high === low ? low + 1 : high); });
  const said = alongAxis(ty);
  const left = Math.max(...said.map(wideOf)) * size + 8;
  const [top, bottom, right] = [size * 1.9, height - size * 3.2, width - size];
  const x = (v) => left + ((v - tx[0]) / (tx.at(-1) - tx[0])) * (right - left);
  const y = (v) => bottom - ((v - ty[0]) / (ty.at(-1) - ty[0])) * (bottom - top);
  const most = view.size ? Math.max(...rows.map((r) => r[view.size.name] ?? 0)) || 1 : 0;
  // The more there are, the smaller and lighter, so that one sees where many lie.
  const crowd = rows.length > 400 ? 3 : rows.length > 120 ? 4 : 5;
  const radius = (r) => (view.size ? 3 + (crowd < 5 ? 11 : 17) * Math.sqrt(Math.max(0, r[view.size.name] ?? 0) / most) : crowd);
  const svg = svgOf(width, height, view.title ?? `${labelOf(view.x)} × ${labelOf(view.y)}`);
  ty.forEach((v, i) => svg.append(s("line", { class: "grid", x1: left, x2: right, y1: y(v), y2: y(v) }), s("text", { x: left - 8, y: y(v) + size * 0.35, "text-anchor": "end" }, said[i])));
  alongAxis(tx).forEach((said, i) => { const at = x(tx[i]); svg.append(s("line", { class: "grid", x1: at, x2: at, y1: top, y2: bottom }), s("text", { x: at, y: bottom + size * 1.3, "text-anchor": "middle" }, said)); });
  svg.append(s("text", { class: "ink", x: 0, y: size }, `↑ ${labelOf(view.y)}`), s("text", { class: "ink", x: right, y: height - size * 0.5, "text-anchor": "end" }, `${labelOf(view.x)} →`));
  const dots = [...rows].sort((a, b) => radius(b) - radius(a)).map((r) => { const dot = s("circle", { class: `mote ${hue(view, r)}${crowd < 5 ? " crowd1" : ""}`, r: radius(r), cx: x(r[view.x.name]), cy: y(r[view.y.name]), "data-id": r.id }); dot.append(s("title", {}, `${titleOf(view, r)}  ${labelOf(view.x)} ${rounded(r[view.x.name])}  ${labelOf(view.y)} ${rounded(r[view.y.name])}`)); return [r, dot]; });
  svg.append(...dots.map(([, dot]) => dot));
  // How the one goes with the other: the straight line that comes nearest to all of them.
  if (rows.length >= 8) {
    const [mx, my] = [xs, ys].map((v) => v.reduce((a, b) => a + b, 0) / v.length);
    const [xx, xy] = xs.reduce(([a, b], v, i) => [a + (v - mx) ** 2, b + (v - mx) * (ys[i] - my)], [0, 0]);
    const at = (v) => my + (xy / (xx || 1)) * (v - mx);
    const [a, b] = [Math.min(...xs), Math.max(...xs)];
    const inside = (v) => Math.min(bottom, Math.max(top, y(at(v))));
    if (xx) svg.append(...["trend0", "trend1"].map((cls) => s("line", { class: cls, x1: x(a), y1: inside(a), x2: x(b), y2: inside(b) })));
  }
  // A finger is larger than a dot, so the nearest one is meant.
  svg.addEventListener("click", (e) => {
    const box = svg.getBoundingClientRect();
    const [px, py] = [e.clientX - box.left, e.clientY - box.top];
    const far = ([r]) => Math.hypot(x(r[view.x.name]) - px, y(r[view.y.name]) - py) - radius(r);
    const near = dots.reduce((a, b) => (far(b) <= far(a) ? b : a));
    if (far(near) > 22) return;
    e.stopPropagation();
    pick.press(near[0], near[1]);
  });
  return svg;
}, { pick: pickable(view), keys: h("div", {}, legendOf(view)) }));

Object.assign(kinds, { histogram, boxes, strip, scatter });
css.push(`
.boxes .rail{height:20px;background:none}.boxes em{position:absolute;top:9px;height:2px;background:var(--dim)}.boxes .rail u{top:2px;height:16px;border-radius:4px;background:color-mix(in srgb,var(--main) 40%,var(--card))}.boxes .rail s{top:0;height:20px;width:3px;margin-left:-1.5px;border-radius:2px;background:var(--main);box-shadow:none}.boxes q{position:absolute;top:7px;width:6px;height:6px;margin-left:-3px;border-radius:50%;border:1.5px solid var(--main);box-sizing:border-box}.boxes q::before,.boxes q::after{content:none}
.boxes .scale{position:relative;display:block;height:1.6em;margin:0 6px;border-top:1px solid var(--line);font-size:.8125em;color:var(--dim)}.scale span{position:absolute;white-space:nowrap;transform:translateX(-50%);padding-top:.2em}.scale span:last-child{transform:translateX(calc(6px - 100%))}
.mote{fill:currentColor;fill-opacity:.55;stroke:currentColor;stroke-width:1.2}.crowd1{fill-opacity:.32;stroke-width:.7}.trend0,.trend1{stroke:var(--card);stroke-width:5;pointer-events:none}.trend1{stroke:var(--ink);stroke-width:1.75;stroke-dasharray:6 4}
`);
