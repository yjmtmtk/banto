const SERIES = 5;

/** How it stands against another time or place: what it was there, and how much more or less that is now. */
const against = (view, m, v, was) => {
  const by = typeof v === "number" && typeof was === "number" && was !== 0 ? (v - was) / Math.abs(was) : null;
  return h("p.than", {}, by !== null && h("b", {}, `${by > 0 ? "↑" : by < 0 ? "↓" : ""}${numbers.format(Math.round(Math.abs(by) * (Math.abs(by) < 0.1 ? 1000 : 100)) / (Math.abs(by) < 0.1 ? 10 : 1))}%`), `${view.than.label} ${measured(m, was)}`);
};

function figures(view) {
  const el = h("div.figures", {});
  return {
    el,
    show(rows, _, data) {
      el.replaceChildren(...view.measures.map((m) => {
        const of = (rows) => rows?.[0]?.[m.name] ?? (m.sums ? 0 : null);
        const v = of(rows);
        return h("div", {}, h("span.dim", {}, measureName(m)), h("strong", {}, typeof v === "string" ? text({ type: "" }, v) : v === null ? "–" : rounded(v), typeof v === "number" && m.unit && h("small", {}, m.unit)), view.than && against(view, m, v, of(data[view.than.key])));
      }));
      // As many beside each other as the longest one leaves room for, so that no number is broken in two.
      const long = Math.max(...[...el.querySelectorAll("strong")].map((e) => [...e.textContent].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : /[,.]/.test(c) ? 0.6 : 1.25), 0)));
      el.style.setProperty("--least", `${Math.max(8, Math.min(long, 20)).toFixed(1)}em`);
    },
  };
}

function filled(view, rows) {
  if (!view.turn) return rows;
  const list = rows.filter((r) => ![null, ""].includes(r[view.by.name] ?? null)).reverse();
  const known = new Map(list.map((r) => [r[view.by.name], r]));
  return between([...known.keys()]).map((key) => known.get(key) ?? { [view.by.name]: key, ...Object.fromEntries(view.measures.map((m) => [m.name, m.sums ? 0 : null])), ...(view.whole ? { total: 0 } : {}) });
}

/** The second thing to group by becomes what stands beside each other. With many of them the largest are shown, and the rest together where they add up. */
function pivoted(view, rows) {
  const [m] = view.measures;
  const all = new Map();
  for (const r of rows) { const v = r[view.split.name]; const id = place(v) ?? ""; const one = all.get(id) ?? { id, v, sum: 0 }; one.sum += Math.abs(Number(r[m.name] ?? 0)); all.set(id, one); }
  const most = view.series ?? SERIES;
  const few = new Set([...all.values()].sort((a, b) => b.sum - a.sum).slice(0, all.size > most && m.sums ? most - 1 : most).map((s) => s.id));
  const { options } = view.split;
  const series = [...all.values()].filter((s) => few.has(s.id)).map((s) => ({ ...s, label: groupName({ by: view.split }, { [view.split.name]: s.v }) })).sort((a, b) => (options ? options.indexOf(a.id) - options.indexOf(b.id) : a.label.localeCompare(b.label, lang, { numeric: true })));
  const measures = series.map((s, i) => ({ name: `s${i}`, label: s.label, unit: m.unit, sums: m.sums }));
  if (few.size < all.size && m.sums) measures.push({ name: "rest", label: t.other, unit: m.unit, sums: true });
  const out = new Map();
  for (const r of rows) {
    const v = r[view.by.name];
    const id = place(v) ?? "";
    if (!out.has(id)) out.set(id, { [view.by.name]: v, ...Object.fromEntries(measures.map((s) => [s.name, m.sums ? 0 : null])), total: 0 });
    const at = series.findIndex((s) => s.id === (place(r[view.split.name]) ?? ""));
    const row = out.get(id);
    if (at >= 0) row[`s${at}`] = r[m.name] ?? (m.sums ? 0 : null);
    else if (m.sums) row.rest += r[m.name] ?? 0;
    row.total += r[m.name] ?? 0;
  }
  const list = [...out.values()];
  if (!view.time && !view.by.options && view.by.type !== "weekday") list.sort((a, b) => b.total - a.total);
  return { view: { ...view, measures, whole: m.sums ? { ...m, name: "total", label: t.total } : null }, rows: list.slice(0, view.limit), more: list.length > view.limit, partly: few.size < all.size && !m.sums };
}

/** Figures by two things: rows and columns, the higher the darker. */
function matrix(view) {
  const [m] = view.measures;
  const frame = scrolled("div.scroll");
  const note = h("p.dim", {});
  const axis = (by, isTime, rows, most) => {
    const all = new Map();
    for (const r of rows) { const v = r[by.name] ?? null; const id = place(v) ?? ""; const one = all.get(id) ?? { id, v, sum: 0 }; one.sum += Number(r[m.name] ?? 0); all.set(id, one); }
    let list = [...all.values()];
    if (isTime) { const keys = between(list.filter((o) => o.id).map((o) => o.id).sort()); list = keys.slice(-most).map((k) => all.get(k) ?? { id: k, v: k, sum: 0 }); return { list, more: keys.length > most }; }
    const order = by.options ? (o) => (by.options.indexOf(o.id) + 1 || 1e9) : by.type === "weekday" || list.every((o) => typeof o.v === "number") ? (o) => o.v ?? 1e9 : m.sums ? (o) => -o.sum : null;
    const named = (o) => groupName({ by }, { [by.name]: o.v });
    list.sort(order ? (p, q) => order(p) - order(q) : (p, q) => named(p).localeCompare(named(q), lang, { numeric: true }));
    return { list: list.slice(0, most), more: list.length > most };
  };
  return {
    el: h("div", {}, frame, note),
    show(rows, more) {
      const [down, right] = [axis(view.by, view.time, rows, view.limit), axis(view.across, view.acrossTime, rows, 60)];
      const known = new Map(rows.map((r) => [JSON.stringify([place(r[view.by.name] ?? null) ?? "", place(r[view.across.name] ?? null) ?? ""]), r[m.name]]));
      const cell = (d, c) => known.get(JSON.stringify([d.id, c.id])) ?? null;
      const high = Math.max(0, ...down.list.flatMap((d) => right.list.map((c) => Number(cell(d, c) ?? 0))));
      const name = (by, o, brief) => groupName({ by }, { [by.name]: o.v }, brief);
      const sum = (list) => list.reduce((n, v) => n + (v ?? 0), 0);
      const totals = m.sums && right.list.length > 1;
      const at = frame.scrollLeft;
      frame.replaceChildren(...(down.list.length ? [h("table.plain.matrix", {},
        h("thead", {}, h("tr", {}, h("th.dim", { scope: "col" }, m.unit), right.list.map((c) => h("th.n", { scope: "col" }, name(view.across, c, true))), totals && h("th.n", { scope: "col" }, t.total))),
        h("tbody", {}, down.list.map((d) => h("tr", {}, rowName(name(view.by, d)), right.list.map((c) => { const v = cell(d, c); return h("td.n", { style: v > 0 && high ? `--part:${Math.round((32 * v) / high)}%` : null }, v === null || (v === 0 && m.sums) ? "" : typeof v === "number" ? rounded(v) : measured(m, v)); }), totals && h("td.n", {}, h("b", {}, rounded(sum(right.list.map((c) => cell(d, c)))))))),
          m.sums && down.list.length > 1 && h("tr", {}, h("th", { scope: "row" }, t.total), right.list.map((c) => h("td.n", {}, h("b", {}, rounded(sum(down.list.map((d) => cell(d, c))))))), totals && h("td.n", {}, h("b", {}, rounded(sum(down.list.flatMap((d) => right.list.map((c) => cell(d, c))))))))))] : []));
      // Of months and days the latest are the ones to see first.
      frame.scrollLeft = frame.dataset.seen || !view.acrossTime ? at : 1e6;
      frame.dataset.seen = "1";
      note.textContent = !down.list.length ? t.none : more || down.more || right.more ? t.rest : "";
    },
  };
}

/** Rows with a bar each, for names of any length. */
function bars(view) {
  if (view.time) return chart(view);
  const el = h("div.bars", {});
  const note = h("p.dim", {});
  const [m] = view.measures;
  if (view.split) {
    const [keys, below] = [h("div", {}), h("div", {})];
    return {
      el: h("div", {}, keys, el, below, note),
      show(data) {
        const { view: now, rows, more } = pivoted(view, data);
        const high = Math.max(0, ...rows.map((r) => r.total));
        keys.replaceChildren(h("p.keys", {}, now.measures.map((s, i) => h("span", {}, h(`i.c${s.name === "rest" ? 7 : i}`, {}), s.label))));
        el.replaceChildren(...rows.map((r) => h("div", {}, h("span", {}, groupName(view, r)), h("b", {}, measured(m, r.total)),
          h("i.parts", {}, now.measures.map((s, i) => r[s.name] > 0 && h(`u.c${s.name === "rest" ? 7 : i}`, { title: `${s.label} ${measured(s, r[s.name])}`, style: `width:${(100 * r[s.name]) / (high || 1)}%` }))))));
        const open = below.querySelector("details")?.open;
        below.replaceChildren(...(rows.length ? [asTable(now, rows)] : []));
        if (open) below.firstChild.open = true;
        note.textContent = !rows.length ? t.none : more ? t.rest : "";
      },
    };
  }
  return {
    el: h("div", {}, el, note),
    show(rows, more) {
      const values = rows.map((r) => Number(r[m.name] ?? 0));
      const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
      const share = (v) => (100 * v) / (high - low || 1);
      el.replaceChildren(...rows.map((r, i) => h("div", {}, h("span", {}, groupName(view, r)), h("b", {}, measured(m, r[m.name])),
        h("i", {}, h(`u${values[i] < 0 ? ".minus" : ""}`, { style: `margin-left:${share(Math.min(0, values[i]) - low)}%;width:${share(Math.abs(values[i]))}%` })))));
      note.textContent = !rows.length ? t.none : more ? t.rest : "";
    },
  };
}

/** Round steps for an axis, from 0 or below. */
function steps(low, high) {
  const span = high - low || 1;
  const rough = span / 4;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= rough);
  const from = Math.floor(low / step) * step;
  const out = [];
  for (let v = from; out.length < 12; v += step) { out.push(Number(v.toPrecision(12))); if (v >= high - step * 1e-9) break; }
  return out;
}

/** Over time: a line, or columns. The line above the chart says the numbers of the place one points at, or of the last. */
function chart(asked, shape) {
  let view = asked;
  const area_ = asked.show === "area";
  const lines = ["line", "area", "cumulative", "years", "control"].includes(asked.show);
  const says = h(`p.says${asked.split ? ".several" : ""}`, { "aria-live": "polite" });
  const [below, note] = [h("div", {}), h("p.dim", {})];
  let rows = [], at = null, partly = false;
  const hueOf = (m, i) => `c${m.name === "rest" ? 7 : i}`;
  const end = () => at ?? view.last ?? rows.length - 1;
  // Of names, unlike of days, none is the one to begin with: all of them together, where they add up.
  const all = () => (partly || !view.measures.every((m) => m.sums) ? null : Object.fromEntries([...view.measures.map((m) => m.name), "total"].map((k) => [k, Number(rows.reduce((n, r) => n + (r[k] ?? 0), 0).toPrecision(12))])));
  const say = () => {
    const sum = at === null && !lines && (view.together || !view.time);
    const r = rows.length ? (sum ? all() : rows[end()]) : null;
    says.replaceChildren(...[r ? [h("span.dim", {}, sum ? t.total : groupName(view, r)), view.whole && h("span", {}, h("b", {}, measured(view.whole, r.total))), ...view.measures.map((m, i) => h("span", {}, view.measures.length > 1 && h(`i.key.${hueOf(m, i)}`, {}), view.measures.length > 1 && h("span.dim", {}, measureName(m)), h("b", {}, measured(m, r[m.name]))))] : []].flat(2).filter(Boolean));
  };
  const { el: area, again } = sized((_, width, size) => {
    const height = Math.round(Math.min(280, Math.max(170, width * 0.42)));
    const stacked = (!lines || area_) && view.measures.length > 1;
    const values = rows.flatMap((r) => (stacked ? [1, -1].map((sign) => view.measures.reduce((n, m) => n + Math.max(0, sign * (r[m.name] ?? 0)), 0) * sign) : view.measures.map((m) => r[m.name]))).concat((view.marks ?? []).map((m) => m.v)).filter((v) => typeof v === "number");
    // What is watched for small changes need not begin at nothing.
    const ticks = view.free ? steps(Math.min(...values), Math.max(...values)) : steps(Math.min(0, ...values), Math.max(0, ...values));
    const said = alongAxis(ticks);
    const wide = (s) => wideOf(s) * size;
    const left = Math.ceil(Math.max(...said.map(wide))) + 8;
    const [top, bottom] = [size * 0.7, height - size * 1.8];
    const y = (v) => bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (bottom - top);
    const band = (width - left) / rows.length;
    // Moments stand as far apart as they are. Days and months are all as long as each other.
    const times = view.moments ? rows.map((r) => Date.parse(r[view.by.name])) : null;
    const x = times && times.at(-1) > times[0] ? (i) => left + 8 + ((times[i] - times[0]) / (times.at(-1) - times[0])) * (width - left - 16) : (i) => left + band * (i + 0.5);
    const names = rows.map((r) => (times ? dated(new Date(r[view.by.name]), times.at(-1) - times[0] > 2 * DAYS ? { month: "numeric", day: "numeric" } : { hour: "numeric", minute: "2-digit" }, zone) : groupName(view, r, true)));
    const every = times ? 1 : Math.ceil((Math.max(...names.map(wide)) + size * 0.8) / band);
    const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", tabindex: "0", "aria-label": `${view.title ?? view.measures.map(measureName).join(", ")}: ${groupName(view, rows[0])} – ${groupName(view, rows.at(-1))}` });
    ticks.forEach((v, i) => svg.append(s("line", { class: v === 0 ? "zero" : "grid", x1: left, x2: width, y1: y(v), y2: y(v) }), s("text", { x: left - 8, y: y(v) + size * 0.35, "text-anchor": "end" }, said[i])));
    // From the last one back, so that the newest always has its name.
    let free = Infinity;
    for (let i = rows.length - 1; i >= 0; i -= every) {
      const half = wide(names[i]) / 2;
      const middle = Math.min(Math.max(x(i), left + half * 0.6), width - half);
      if (middle + half > free) continue;
      free = middle - half - size * 0.5;
      svg.append(s("text", { x: middle, y: height - size * 0.35, "text-anchor": "middle" }, names[i]));
    }
    const mark = s("line", { class: "mark", y1: top, y2: bottom, x1: -999, x2: -999 });
    if (lines) svg.append(mark);
    const columns = [];
    const dots = [];
    const marks = [];
    for (const { v, label } of view.marks ?? []) { svg.append(s("line", { class: "goal", x1: left, x2: width, y1: y(v), y2: y(v) })); marks.push([y(v), label]); }
    // What stands on top of each other: how high it is below each of them.
    const below = rows.map(() => 0);
    if (area_ && rows.length > 1) view.measures.forEach((m, k) => {
      const [low, high] = [[...below], below.map((n, i) => (below[i] = n + (rows[i][m.name] ?? 0)))];
      svg.append(s("path", { class: `fill ${hueOf(m, k)}`, d: `${high.map((v, i) => `${i ? "L" : "M"}${x(i)} ${y(v)}`).join("")}${low.map((v, i) => `L${x(i)} ${y(v)}`).reverse().join("")}Z` }));
    });
    else if (lines) view.measures.forEach((m, k) => {
      // Where nothing is known, the line stops. Moments are only those at which something was measured, of one or of another.
      let path = "", down = false;
      rows.forEach((r, i) => { const v = r[m.name]; if (typeof v !== "number") return void (down &&= !!view.moments); path += `${down ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; down = true; });
      if (!view.free && view.measures.length === 1 && values.length === rows.length + (view.marks?.length ?? 0) && rows.length > 1) svg.append(s("path", { class: `wash ${hueOf(m, k)}`, d: `${path}L${x(rows.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z` }));
      svg.append(s("path", { class: `stroke ${hueOf(m, k)}`, d: path, pathLength: 1 }));
      dots.push(s("circle", { class: `dot ${hueOf(m, k)}`, r: 5, cx: -9, cy: -9 }));
      svg.append(dots[k]);
    });
    if (!lines) rows.forEach((r, i) => {
      const w = Math.max(1, Math.min(44, band * 0.62, band - 2));
      const from = x(i) - w / 2;
      const sums = [0, 0];
      const parts = view.measures.map((m) => r[m.name] ?? 0);
      columns.push(s("g", { class: "columns" }));
      parts.forEach((v, k) => {
        if (!v) return;
        const [dir, side] = v < 0 ? [-1, 1] : [1, 0];
        // A hair of space between what stands on top of each other.
        const a = y(sums[side]) - (sums[side] ? 1.5 * dir : 0);
        sums[side] += v;
        const b = y(sums[side]);
        if ((a - b) * dir <= 0) return;
        const last = !parts.slice(k + 1).some((n) => n * dir > 0);
        const round = last ? Math.min(4, w / 2, Math.abs(a - b)) : 0;
        columns[i].append(s("path", { class: hueOf(view.measures[k], k), d: `M${from} ${a}V${b + round * dir}Q${from} ${b} ${from + round} ${b}H${from + w - round}Q${from + w} ${b} ${from + w} ${b + round * dir}V${a}Z` }));
      });
      svg.append(columns[i]);
    });
    if (view.odd) rows.forEach((r, i) => view.odd(r) && svg.append(s("circle", { class: "odd", r: 4.5, cx: x(i), cy: y(r[view.measures[0].name]) })));
    // What a line across means stands at the end where the fewest values are in the way.
    for (const [at, label] of marks) {
      const inTheWay = (from, to, middle) => rows.reduce((n, r, i) => n + (i && x(i) >= from - 6 && x(i - 1) <= to + 6 ? view.measures.filter((m) => { const two = [rows[i - 1][m.name], r[m.name]]; return two.every((v) => typeof v === "number") && y(Math.max(...two)) < middle + size && y(Math.min(...two)) > middle - size; }).length : 0), 0);
      const w = wide(label);
      const [best] = [[width - w, -1], [left + 4, -1], [width - w, 1], [left + 4, 1]].map(([from, side]) => ({ from, y: at + (side < 0 ? -4 : size + 2), n: inTheWay(from, from + w, at + side * size * 0.7) + (side > 0 ? 0.5 : 0) })).sort((a, b) => a.n - b.n);
      svg.append(s("text", { class: "halo", x: best.from, y: best.y }, label));
    }
    const point = () => {
      const i = end();
      if (lines) {
        if (!area_) view.measures.forEach((m, k) => { const v = rows[i][m.name]; dots[k].setAttribute("cx", typeof v === "number" ? x(i) : -999); dots[k].setAttribute("cy", typeof v === "number" ? y(v) : -9); });
        for (const end of ["x1", "x2"]) mark.setAttribute(end, at === null ? -999 : x(i));
      } else columns.forEach((c, n) => c.classList.toggle("off", at !== null && n !== at));
      say();
    };
    const nearest = (at) => rows.reduce((best, _, i) => (Math.abs(x(i) - at) < Math.abs(x(best) - at) ? i : best), 0);
    const move = (e) => { const i = nearest(e.clientX - svg.getBoundingClientRect().left); if (i !== at) { at = i; point(); } };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { at = null; point(); } });
    svg.addEventListener("keydown", (e) => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (by) { e.preventDefault(); at = Math.min(rows.length - 1, Math.max(0, end() + by)); point(); }
    });
    area.replaceChildren(svg);
    point();
  });
  return {
    el: h("div", {}, says, area, below, note),
    show(data, more) {
      const open = below.querySelector("details")?.open;
      const cut = asked.split && pivoted(asked, data);
      view = cut ? cut.view : asked;
      rows = filled(view, cut ? cut.rows : data);
      if (shape && rows.length) ({ view, rows } = shape(view, rows));
      says.classList.toggle("several", !!view.whole);
      area.hidden = !rows.length;
      at = null;
      partly = more || cut?.more || cut?.partly;
      say();
      if (rows.length) again();
      below.replaceChildren(...(rows.length ? [asTable(view, rows)] : []));
      if (open) below.firstChild.open = true;
      // Without one, a name to tell what the number is.
      note.textContent = !rows.length ? t.none : cut?.partly ? t.rest : "";
    },
  };
}

Object.assign(kinds, { numbers: figures, bars, columns: (view) => chart(view), line: (view) => chart(view), matrix });
css.push(`
.fill{fill:currentColor;fill-opacity:.8;stroke:var(--card);stroke-width:1.5}.goal{stroke:var(--dim);stroke-dasharray:4 4}.odd{fill:var(--alert);stroke:var(--card);stroke-width:1.5}
.than{margin:.1em 0 0;font-size:.875em;color:var(--dim)}.than b{color:var(--ink);font-weight:600;margin-right:.6em}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--least)),1fr));gap:1em 1.25em}.figures div{display:flex;flex-direction:column}.figures strong{white-space:nowrap;font-size:2em;line-height:1.25;letter-spacing:-.02em}.figures small{font-size:.5em;font-weight:500;letter-spacing:0;margin-left:.25em}
.matrix{border-collapse:separate;border-spacing:0}.matrix td,.matrix th{padding:.45em .6em;white-space:nowrap}.matrix th:first-child{position:sticky;left:0;background:var(--card);z-index:1;padding-left:0;color:var(--ink);max-width:11em;white-space:normal;min-width:6em}.matrix td{background:color-mix(in srgb,var(--main) var(--part,0%),transparent)}
.says{display:flex;flex-wrap:wrap;gap:.1em 1em;align-items:baseline;margin:0 0 .25em}.says>span:not(.dim){display:inline-flex;gap:.4em;align-items:baseline}.says b{font-size:1.25em;line-height:1.4}.several{gap:.1em 1.25em;margin-bottom:.6em}.several>.dim{flex:0 0 100%}.several>span:nth-child(2){flex:0 0 100%}.several>span:nth-child(2) b{font-size:1.75em;line-height:1.25;letter-spacing:-.02em}.several>span:nth-child(n+3){font-size:.9375em}.several>span:nth-child(n+3) b{font-size:1em}.key{width:12px;height:3px;border-radius:2px;align-self:center;background:currentColor}
`);
