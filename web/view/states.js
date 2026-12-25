/* ---- How things stand ---- */
Object.assign(t, ja ? { late: "過ぎています", todays: "今日", soon: "7日のうち", later: "そのあと", by: (n) => (n < 0 ? `${-n}日過ぎ` : n === 0 ? "今日" : `あと${n}日`), low: "足りない", near: "少なめ", enough: "足りている", least: "最低", done: (a, b) => `${b}件中 ${a}件` }
  : { late: "Overdue", todays: "Today", soon: "Within 7 days", later: "Later", by: (n) => (n < 0 ? `${-n} d late` : n === 0 ? "today" : `${n} d`), low: "Too little", near: "Getting low", enough: "Enough", least: "at least", done: (a, b) => `${a} of ${b}` });

/** A board with a row for each. */
function swimlanes(view) {
  const { pick, el } = pickable(view);
  const frame = h("div.scroll", { tabIndex: 0 });
  el.prepend(frame);
  const part = plain("div", (rows) => {
    if (!rows.length) return frame.replaceChildren(), [];
    const columns = under(view.by, view.by.options.map((o) => ({ [view.by.name]: o })).concat(rows.filter((r) => !view.by.options.includes(r[view.by.name]))));
    const lanes = under(view.lane, rows);
    if (!view.lane.options) lanes.sort((a, b) => !a.id - !b.id || a.name.localeCompare(b.name, lang, { numeric: true }));
    const in1 = (r, c) => (place(r[view.by.name]) ?? "") === c.id;
    frame.replaceChildren(h("div.swim", { style: `--n:${columns.length}` }, h("div.corner", {}), columns.map((c) => h("div.top1", {}, h(`i.spot.${c.tone}`, {}), h("span", {}, c.name), h("small", {}, String(rows.filter((r) => in1(r, c)).length)))),
      lanes.map((l) => [h("h4", {}, l.name), columns.map((c) => h("div.pool", {}, l.rows.filter((r) => in1(r, c)).map((r) => h(`button.chip.${c.tone}`, { type: "button", ...opens(pick, r) }, h("span", {}, titleOf(view, r)), view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("small", {}, said); })))))])));
    pick.mark();
    return [h("span", {})];
  });
  return { ...part, el: h("div", {}, el, part.el) };
}

const checklist = (view) => listing(view, (rows) => {
  const done = rows.filter((r) => r[view.value]).length;
  return h("div", {}, h("div.bars.sofar", {}, h("div", {}, h("span", {}, t.done(numbers.format(done), numbers.format(rows.length))), h("b", {}, percent(done / rows.length)), h("i.meter", {}, h("u", { style: `width:${(100 * done) / rows.length}%` })))),
    h("div.days", {}, under(view.by, rows).map((g) => h("section", {}, g.name && h("h4", {}, g.name, h("small", {}, `${g.rows.filter((r) => r[view.value]).length} / ${g.rows.length}`)), [...g.rows].sort((a, b) => !!a[view.value] - !!b[view.value]).map((r) => {
      const box = h(`div.line.check1${r[view.value] ? ".done1" : ""}`, {});
      box.prepend(h("div.top", {}, h("i", { role: "img", "aria-label": r[view.value] ? t.yes : t.no }, r[view.value] ? "✓" : ""), opener(view, r.id, titleOf(view, r), box), besides(view, r)));
      return pressed(box);
    })))));
});

const deadlines = (view) => plain("div.days", (rows) => {
  const groups = [[t.late, "late1", (n) => n < 0], [t.todays, "due1", (n) => n === 0], [t.soon, "", (n) => n > 0 && n < 7], [t.later, "", (n) => n >= 7]];
  const all = rows.map((r) => ({ r, n: Math.round((Date.parse(dayOf(r[view.by])) - Date.parse(today)) / DAYS) }));
  return groups.map(([name, cls, is]) => { const those = all.filter((o) => is(o.n)); return those.length > 0 && h(`section${cls && `.${cls}`}`, {}, h("h4", {}, name, h("small", {}, String(those.length))), those.map(({ r, n }) => {
    const box = h("div.line", {});
    box.prepend(h("div.top", {}, h("b.when", {}, t.by(n)), opener(view, r.id, titleOf(view, r), box), h("span.dim", {}, `${day(dayOf(r[view.by]))} ${clock(view, r)}`.trim()), besides(view, r)));
    return pressed(box);
  })); });
});

/** The emptiest first: how much there is of the least there should be. */
const levels = (view) => complete(view, "div.bars.levels", (rows) => {
  const m = { unit: view.unit };
  const of = (r, key) => (typeof view[key] === "number" ? view[key] : view[key] === undefined ? null : r[view[key]]);
  const list = rows.filter((r) => typeof of(r, "low") === "number").map((r) => { const [v, low] = [r[view.value] ?? 0, of(r, "low")]; return { r, v, low, share: low > 0 ? v / low : v > 0 ? 99 : 0, goal: of(r, "goal") }; }).sort((a, b) => a.share - b.share);
  const count = [0, 0, 0];
  const at = (o) => (o.v < o.low ? 0 : o.v < o.low * 1.2 ? 1 : 2);
  list.forEach((o) => count[at(o)]++);
  return list.length ? [h("p.keys", {}, [[t.low, "alert1"], [t.near, "c3"], [t.enough, "c0"]].map(([name, tone], i) => count[i] > 0 && h("span", {}, h(`i.${tone}`, {}), `${name} ${count[i]}`))), ...list.slice(0, 100).map((o) => {
    const most = Math.max(o.goal ?? o.low * 2, o.v, 1e-9);
    const box = h("div", {});
    box.prepend(h("span", {}, opener(view, o.r.id, titleOf(view, o.r), box)), h("b", {}, measured(m, o.v), h("small", {}, `${t.least} ${measured(m, o.low)}`)), h("i.meter.target", {}, h(`u.${["alert1", "c3", "c0"][at(o)]}`, { style: `width:${(100 * o.v) / most}%` }), h("s", { style: `left:${(100 * o.low) / most}%` })));
    return pressed(box);
  })] : [];
});

/** Where things are, with how each stands. */
function plan(view) {
  const { pick, el } = pickable(view);
  const body = h("div", {});
  el.prepend(body);
  const states = view.color.options ?? [true, false];
  const toneOf = (v) => (view.color.options ? tone(view.color, v) : v ? "c0" : "c7");
  const part = complete(view, "div", (rows) => {
    if (!rows.length) return body.replaceChildren(), [];
    const seat = (r, style) => h(`button.seat.${toneOf(r[view.color.name])}`, { type: "button", style, title: `${titleOf(view, r)} ${text(view.color, r[view.color.name])}`, ...opens(pick, r) }, h("span", {}, titleOf(view, r)));
    body.replaceChildren(h("p.keys", {}, states.map((o) => h("span", {}, h(`i.${toneOf(o)}`, {}), `${text(view.color, o)} ${rows.filter((r) => (view.color.options ? r[view.color.name] === o : !!r[view.color.name] === o)).length}`))),
      ...under(view.by, rows).map((g) => {
        if (!view.row) return h("section", {}, g.name && h("h4", {}, g.name), h("div.seats", {}, g.rows.map((r) => seat(r))));
        // Whoever has no place, or one where somebody is already, stands below. Nobody is left out.
        const placed = new Map();
        const known = g.rows.filter((r) => typeof r[view.row] === "number" && typeof r[view.column] === "number");
        const [top, left] = [Math.min(...known.map((r) => r[view.row])), Math.min(...known.map((r) => r[view.column]))];
        for (const r of known) {
          const [y, x] = [Math.round(r[view.row] - top) + 1, Math.round(r[view.column] - left) + 1];
          if (y <= 200 && x <= 60 && !placed.has(`${y}/${x}`)) placed.set(`${y}/${x}`, r);
        }
        const wide = Math.max(1, ...[...placed.keys()].map((k) => Number(k.split("/")[1])));
        const others = g.rows.filter((r) => placed.get(`${Math.round(r[view.row] - top) + 1}/${Math.round(r[view.column] - left) + 1}`) !== r);
        return h("section", {}, g.name && h("h4", {}, g.name),
          placed.size > 0 && h("div.scroll", {}, h("div.seats.fixed", { style: `--n:${wide}` }, [...placed].map(([at, r]) => seat(r, `grid-area:${at}`)))),
          others.length > 0 && h("div.seats.others", {}, others.map((r) => seat(r))));
      }).filter(Boolean));
    pick.mark();
    return [h("span", {})];
  });
  return { ...part, el: h("div", {}, el, part.el) };
}

/** To be read from the other end of a room. */
const queue = (view) => ({
  el: h("div.queue", {}),
  show(rows) {
    // Numbers and short names in large. Long ones have to fit too.
    this.el.classList.toggle("long1", rows.some((r) => wideOf(titleOf(view, r)) > 7));
    this.el.replaceChildren(...view.steps.map((o, i) => { const those = rows.filter((r) => r[view.by.name] === o); return h(`section${i === 0 ? ".called" : ""}`, {}, h("h3", {}, h(`i.spot.${tone(view.by, o)}`, {}), text(view.by, o)), h("div", {}, those.length ? those.slice(0, 30).map((r) => h("div", {}, h("strong", {}, titleOf(view, r)), view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("small", {}, said); }))) : h("span.dim", {}, "–"))); }));
  },
});

Object.assign(kinds, { swimlanes, checklist, deadlines, levels, plan, queue });
css.push(`
.swim{display:grid;grid-template-columns:6.5em repeat(var(--n),minmax(8.5em,1fr));min-width:max-content}.swim>*{border-bottom:1px solid var(--line);padding:.4em .3em}.swim h4,.corner{position:sticky;left:0;z-index:1;background:var(--card);color:var(--ink);padding-left:0;overflow-wrap:anywhere}.top1{display:flex;gap:.45em;align-items:center;font-weight:600;font-size:.9375em}.top1 small{color:var(--dim);font-weight:500}.pool{display:grid;gap:4px;align-content:start}.chip{min-height:36px;text-align:left;font-weight:500;font-size:.875em;line-height:1.4;padding:.35em .6em;border-radius:7px;background:color-mix(in srgb,currentColor 18%,var(--card));border:0;border-left:3px solid currentColor;overflow-wrap:anywhere}.chip span,.chip small{color:var(--ink);display:block}.chip small{opacity:.75}.chip[aria-pressed=true]{outline:2px solid currentColor}
.sofar{margin-bottom:.75em}.check1 i{flex:none;width:1.35em;height:1.35em;border-radius:6px;border:2px solid var(--dim);box-sizing:border-box;display:inline-grid;place-items:center;font-style:normal;font-weight:800;font-size:.9em;align-self:center;line-height:1}.done1 i{background:var(--main);border-color:var(--main);color:var(--on-main)}.done1 .open{color:var(--dim);font-weight:500}
.days h4 small{font-weight:500;margin-left:.6em}.late1 h4,.late1 .when{color:var(--alert)}.due1 h4{color:var(--ink)}.when{min-width:4.5em;font-variant-numeric:tabular-nums;font-weight:600}
.alert1{color:var(--alert)}.levels .target{position:relative;overflow:visible!important}.levels u{background:currentColor}.levels .target s{position:absolute;top:-4px;bottom:-4px;width:3px;margin-left:-1.5px;background:var(--ink);border-radius:2px}
.seats{display:grid;grid-template-columns:repeat(auto-fill,minmax(3.6em,1fr));gap:5px}.seats.others:not(:first-child){margin-top:10px}.seats.fixed{grid-template-columns:repeat(var(--n),minmax(2.6em,4em));justify-content:start}.seat{min-height:2.8em;min-width:0;padding:.2em .25em;border-radius:8px;border:1.5px solid currentColor;background:color-mix(in srgb,currentColor 26%,var(--card));font-size:.875em;line-height:1.2;overflow:hidden;font-weight:600}.seat span{color:var(--ink);overflow-wrap:anywhere}.seat.c7{background:none;border-color:color-mix(in srgb,currentColor 55%,var(--card))}.seat[aria-pressed=true]{outline:3px solid currentColor}.view section h4:first-child{padding-top:.5em}
.queue{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17em),1fr));gap:1em}.queue section{background:var(--back);border-radius:14px;padding:1em 1.25em}.queue h3{display:flex;gap:.5em;align-items:center;font-size:1.25em;margin-bottom:.4em}.queue section>div{display:flex;flex-wrap:wrap;gap:.3em 1.2em}.queue strong{font-size:2em;line-height:1.3;font-variant-numeric:tabular-nums;display:block}.called strong{font-size:3.2em}.called{background:color-mix(in srgb,var(--main) 14%,var(--card))}.queue.long1 strong{font-size:1.4em}.queue.long1 .called strong{font-size:1.9em}.queue small{color:var(--dim)}
`);
