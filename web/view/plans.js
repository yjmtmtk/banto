/* ---- Days and hours, laid out in other ways ---- */
Object.assign(t, ja ? { tomorrow: "明日" } : { tomorrow: "Tomorrow" });

const agenda = (view) => plain("div.agenda", (rows) => [...byDay(view, rows)].map(([d, those]) => {
  const at = new Date(`${d}T00:00Z`);
  const near = d === today ? t.today : d === iso(Date.parse(today) + DAYS) ? t.tomorrow : null;
  return h(`section${d === today ? ".today" : ""}`, {}, h("div.date1", {}, h("strong", {}, String(at.getUTCDate())), h("span", {}, dated(at, { ...year(d), month: "short" }, "UTC")), h("span", {}, near ?? dated(at, { weekday: "short" }, "UTC"))), h("div", {}, those.map((r) => {
    const box = h(`div.event.${hue(view, r)}`, {});
    box.append(h("div.top", {}, clock(view, r) && h("time", {}, clock(view, r)), opener(view, r.id, titleOf(view, r), box)), h("div.top.dim", {}, besides(view, r)));
    const open = box.querySelector(".details");
    if (open) box.append(open);
    return pressed(box);
  })));
}));

/** The lanes there are, with what is in each. Those of a collection are there without anything in them too. */
function lanesOf(view, known, items) {
  const { lane } = view;
  const lanes = new Map((known ?? (lane.options ?? []).map((o) => ({ id: o, name: text(lane, o) }))).map((l) => [l.id, { name: l.name, items: [] }]));
  for (const item of items) for (const v of [item.r[lane.name] ?? null].flat()) {
    const id = place(v);
    if (!lanes.has(id)) lanes.set(id, { name: id ? text(lane, v) || t.unknown : t.empty, items: [] });
    lanes.get(id).items.push(item);
  }
  return [...lanes.values()];
}
const knownLanes = (view, data) => (view.lanes && !data.more.includes(view.lanes) ? data[view.lanes].map(({ id, ...rest }) => ({ id, name: String(Object.values(rest)[0] ?? "") || t.unknown })) : null);
/** What turns, with lanes. */
function laned(view, body, draw) {
  let known = null;
  const pick = picker(view);
  const part = turning(view, [h("div", {}, legendOf(view)), body, pick.el], (rows, window, span, fresh) => { if (fresh) pick.clear(); const n = draw(rows, window, span, fresh, known, pick); pick.mark(); return n; });
  return { ...part, show(rows, more, data) { known = knownLanes(view, data); part.show(rows, more); } };
}

function yearly(view) {
  const body = h("div", {});
  let chosen = null;
  const part = turning(view, [h("div", {}, legendOf(view)), body], (rows, [from, to]) => {
    const [a, b] = [Date.parse(from), Date.parse(to)];
    const on = new Map();
    for (const i of placed(view, rows, a, b)) for (let d = Math.floor(Math.max(a, i.start) / DAYS) * DAYS; d < Math.min(b, i.end); d += DAYS) on.set(iso(d), [...(on.get(iso(d)) ?? []), i.r]);
    const grid = yearOf(from, to, (d) => {
      const those = on.get(d) ?? [];
      const tones = [...new Set(those.map((r) => hue(view, r)))];
      return h(`button.date${tones.length ? `.${tones[0]}` : ""}${d === today ? ".now1" : ""}`, { type: "button", disabled: !those.length, "aria-pressed": String(d === chosen), "aria-label": `${day(d)} ${those.map((r) => titleOf(view, r)).join(", ")}`, title: those.map((r) => titleOf(view, r)).join("\n"), onclick: () => { chosen = chosen === d ? null : d; part.again(); } }, h("span", {}, String(Number(d.slice(8)))), tones.length > 1 && h("em", {}, tones.slice(1, 3).map((c) => h(`i.${c}`, {}))));
    });
    if (chosen && on.has(chosen)) [...grid.children][(Number(chosen.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(chosen.slice(5, 7)) - Number(from.slice(5, 7))]?.after(h("div.those", {}, h("h4", {}, day(chosen)), on.get(chosen).map((r) => { const box = h("div.line", {}); box.prepend(h("div.top", {}, h(`i.spot.${hue(view, r)}`, {}), opener(view, r.id, titleOf(view, r), box), besides(view, r))); return pressed(box); })));
    body.replaceChildren(grid);
    return on.size;
  });
  return part;
}

/** One day by the hour, with a column for each. */
const daily = (view) => {
  const frame = h("div.scroll", { tabIndex: 0 });
  return laned(view, frame, (rows, [from], _, fresh, known, pick) => {
    const a = Date.parse(from);
    const items = placed(view, rows, a, a + DAYS);
    const [low, high] = hours(items, [a]);
    const lanes = lanesOf(view, known, items.map((i) => ({ ...i, start: Math.max(i.start, a) - a, end: Math.min(i.end, a + DAYS) - a })));
    const y = (v) => ((v - low * HOUR) / HOUR) * 3;
    const now = wall(new Date().toISOString()) - a;
    const at = frame.scrollLeft;
    frame.replaceChildren(h("div.week", { style: `--high:${(high - low) * 3}em;grid-template-columns:3em repeat(${lanes.length},minmax(6.5em,1fr))` },
      h("div.name", {}), lanes.map((l) => h("div.head", {}, h("b", {}, l.name))),
      h("div.name.hours", {}, Array.from({ length: high - low }, (_, i) => h("span", { style: `top:${i * 4}em` }, `${low + i}:00`))),
      lanes.map(({ items }) => { const n = apart(items); return h("div.col", {}, items.map((i) => h(`button.bar.${hue(view, i.r)}`, { type: "button", title: `${time(a + i.start)}–${time(a + i.end)} ${titleOf(view, i.r)}`, style: `top:${y(i.start)}em;height:${Math.max(1.4, y(i.end) - y(i.start))}em;left:${(100 * i.at) / n}%;width:${100 / n}%`, ...opens(pick, i.r) }, h("span", {}, titleOf(view, i.r)), h("small", {}, `${time(a + i.start)}–${time(a + i.end)}`), view.fields.slice(1).map((f) => { const said = text(f, i.r[f.name]); return said && h("small", {}, said); }))), now >= low * HOUR && now < high * HOUR && h("i.now", { style: `top:${y(now)}em` })); })));
    if (!fresh) frame.scrollLeft = at;
    return items.length;
  });
};

const heads = (from, to) => { const out = []; for (let d = Date.parse(from); d < Date.parse(to); d += DAYS) out.push({ at: d, id: iso(d), free: [0, 6].includes(new Date(d).getUTCDay()), el: () => h(`th${iso(d) === today ? ".today" : ""}`, { scope: "col" }, h("b", {}, String(new Date(d).getUTCDate())), h("small", {}, dated(new Date(d), { weekday: "narrow" }, "UTC"))) }); return out; };
/** Today stands in sight. */
const toToday = (frame, fresh, at) => { const now = frame.querySelector("th.today"); frame.scrollLeft = !fresh ? at : now ? Math.max(0, now.offsetLeft - frame.clientWidth / 2) : 0; };
const planner = (view) => {
  const frame = h("div.scroll", { tabIndex: 0 });
  return laned(view, frame, (rows, [from, to], span, fresh, known, pick) => {
    const items = rows.map((r) => ({ r, d: r[view.by] ? dayOf(r[view.by]) : "" })).filter((i) => i.d >= from && i.d < to);
    const days = heads(from, to);
    const at = frame.scrollLeft;
    const own = view.fields.filter((f) => f.name !== "id");
    frame.replaceChildren(h(`table.plain.roster${span === "week" ? ".seven" : ""}`, {}, h("thead", {}, h("tr", {}, h("td", {}), days.map((d) => d.el()))), h("tbody", {}, lanesOf(view, known, items).map((l) => h("tr", {}, h("th", { scope: "row" }, l.name), days.map((d) => h(`td${d.free ? ".free" : ""}`, {}, l.items.filter((i) => i.d === d.id).map(({ r }) => h(`button.chip.${hue(view, r)}`, { type: "button", ...opens(pick, r) }, view.color && h("span", {}, text(view.color, r[view.color.name])), clock(view, r) && h("small", {}, clock(view, r)), own.map((f, i) => { const said = text(f, r[f.name]); return said && h(view.color || i ? "small" : "span", {}, said); }))))))))));
    toToday(frame, fresh, at);
    return items.length;
  });
};
/** A mark for each day, and how many of each there were. */
const attendance = (view) => {
  const frame = h("div.scroll", { tabIndex: 0 });
  const { color } = view;
  const all = color.options ?? [true, false];
  const toneOf = (v) => (color.options ? tone(color, v) : v ? "c2" : "c1");
  // As few letters as tell them apart.
  const marks = new Map(all.map((o) => [o, color.options ? [...text(color, o)][0] : o ? "○" : "×"]));
  if (new Set(marks.values()).size < all.length) for (const o of all) marks.set(o, [...text(color, o)].slice(0, 2).join(""));
  return laned(view, frame, (rows, [from, to], span, fresh, known, pick) => {
    const items = rows.map((r) => ({ r, d: r[view.by] ? dayOf(r[view.by]) : "" })).filter((i) => i.d >= from && i.d < to);
    const days = heads(from, to);
    const at = frame.scrollLeft;
    frame.replaceChildren(h("table.plain.roster.marks", {}, h("thead", {}, h("tr", {}, h("td", {}), days.map((d) => d.el()), all.map((o) => h("th.sum1", { scope: "col", title: text(color, o) }, h(`i.spot.${toneOf(o)}`, {}), marks.get(o))))), h("tbody", {}, lanesOf(view, known, items).map((l) => h("tr", {}, h("th", { scope: "row" }, l.name), days.map((d) => h(`td${d.free ? ".free" : ""}`, {}, l.items.filter((i) => i.d === d.id).slice(0, 2).map(({ r }) => h(`button.mark1.${toneOf(r[color.name])}`, { type: "button", title: text(color, r[color.name]), "aria-label": `${l.name} ${day(d.id)} ${text(color, r[color.name])}`, ...opens(pick, r) }, h("span", {}, marks.get(color.options ? r[color.name] : !!r[color.name]) ?? "·"))))), all.map((o) => h("td.n.sum1", {}, String(l.items.filter((i) => (color.options ? i.r[color.name] === o : !!i.r[color.name] === o)).length || ""))))))));
    toToday(frame, fresh, at);
    return items.length;
  });
};

const timetable = (view) => {
  const { pick, el } = pickable(view);
  const frame = h("div.scroll", { tabIndex: 0 });
  el.prepend(h("div", {}, legendOf(view)), frame);
  const part = plain("div", (rows) => {
    const list = rows.filter((r) => r[view.by] >= 1 && r[view.by] <= 7);
    if (!list.length) return frame.replaceChildren(), [];
    const lines = under(view.row, list);
    if (!view.row.options) lines.sort((a, b) => a.name.localeCompare(b.name, lang, { numeric: true }));
    const days = Array.from({ length: Math.max(5, ...list.map((r) => r[view.by])) }, (_, i) => i + 1);
    const now = new Date(`${today}T00:00Z`).getUTCDay() || 7;
    frame.replaceChildren(h("table.plain.roster.seven", {}, h("thead", {}, h("tr", {}, h("td", {}), days.map((d) => h(`th${d === now ? ".today" : ""}`, { scope: "col" }, h("b", {}, dated(new Date(Date.UTC(2024, 0, d)), { weekday: "short" }, "UTC")))))), h("tbody", {}, lines.map((l) => h("tr", {}, h("th", { scope: "row" }, l.name), days.map((d) => h("td", {}, l.rows.filter((r) => r[view.by] === d).map((r) => h(`button.chip.${hue(view, r)}`, { type: "button", ...opens(pick, r) }, h("span", {}, titleOf(view, r)), view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("small", {}, said); }))))))))));
    pick.mark();
    return [h("span", {})];
  });
  return { ...part, el: h("div", {}, el, part.el) };
};

Object.assign(kinds, { agenda, year: yearly, day: daily, planner, attendance, timetable });
css.push(`
.agenda section{display:grid;grid-template-columns:3.6em 1fr;gap:1em;padding:.7em 0;border-top:1px solid var(--line)}.agenda section:first-child{border:0}.date1{text-align:center;color:var(--dim);font-size:.875em;line-height:1.35;padding-top:.2em}.date1 strong{display:block;font-size:1.75em;line-height:1.2;color:var(--ink);font-weight:600}.date1 span{display:block}.today .date1 strong{background:var(--main);color:var(--on-main);border-radius:50%;width:1.6em;line-height:1.6;margin:0 auto .1em}.event{border-left:4px solid currentColor;border-radius:4px;padding:.2em 0 .2em .75em;margin:.1em 0 .5em}.event>*{color:var(--ink)}.event .top{display:flex;flex-wrap:wrap;gap:.1em .75em;align-items:baseline}.event .dim,.event time{color:var(--dim)}.event time{font-variant-numeric:tabular-nums}
.date{box-sizing:border-box;position:relative;display:grid;place-items:center;min-height:0;min-width:0;padding:0;border:0;background:none;aspect-ratio:1;border-radius:4px;font-size:.75em;font-weight:400;opacity:1}.date span{color:var(--dim)}.date:enabled{cursor:pointer;background:color-mix(in srgb,currentColor 38%,var(--card))}.date[class*=" c"]{font-weight:600}.date:enabled span{color:var(--ink)}.date em{position:absolute;bottom:1px;display:flex;gap:1px}.date em i{width:4px;height:4px;border-radius:50%;background:currentColor}.date[aria-pressed=true],.date:focus-visible{outline:2px solid var(--ink)}.those{grid-column:1/-1;background:var(--back);border-radius:12px;padding:.25em .9em .5em;margin:.4em 0}
.roster{border-collapse:separate;border-spacing:0}.roster th,.roster td{padding:3px 2px;border-bottom:1px solid var(--line);vertical-align:top}.roster thead th{text-align:center;vertical-align:bottom;min-width:1.9em}.roster thead b{display:block;font-size:1.05em;color:var(--ink);line-height:1.4}.roster thead small{color:var(--dim)}.roster .today b{background:var(--main);color:var(--on-main);border-radius:1em;padding:0 .4em}.roster tbody th,.roster thead td{position:sticky;left:0;z-index:1;background:var(--card);color:var(--ink);font-size:.9375em;padding-right:.6em;text-align:left;white-space:normal;min-width:4.5em;max-width:8em;vertical-align:middle}.roster .free{background:color-mix(in srgb,var(--ink) 4%,transparent)}.seven{width:100%}.seven thead th{min-width:4.4em}
.chip{display:block;width:100%;min-height:32px;text-align:left;font-weight:500;font-size:.8125em;line-height:1.35;padding:.3em .45em;border-radius:7px;background:color-mix(in srgb,currentColor 22%,var(--card));border:0;border-left:3px solid currentColor;overflow-wrap:anywhere}.chip+.chip{margin-top:2px}.chip span,.chip small{color:var(--ink);display:block}.chip small{opacity:.75}.chip[aria-pressed=true]{outline:2px solid currentColor}
.mark1{display:grid;min-height:0;min-width:0;padding:0;border:0;place-items:center;width:1.7em;height:1.7em;margin:auto;border-radius:6px;cursor:pointer;background:color-mix(in srgb,currentColor 30%,var(--card));font-size:.8125em;font-weight:650}.mark1 span{color:var(--ink)}.mark1[aria-pressed=true],.mark1:focus-visible{outline:2px solid var(--ink)}.sum1{text-align:right!important;padding-left:.7em!important;vertical-align:middle!important;white-space:nowrap}.sum1 .spot{display:inline-block;margin-right:.3em}
`);
