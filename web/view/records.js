const table = (view) => listing(view, (rows, all, sort) => h("table", {},
  h("thead", {}, h("tr", {}, view.fields.map((f) => {
    const [now, label] = [sort?.now?.name === f.name && sort.now, labelOf(f)];
    return h(`th${isNumber(all, f) ? ".n" : ""}`, { scope: "col", "aria-sort": now ? (now.down ? "descending" : "ascending") : null }, sort ? h("button", { type: "button", onclick: () => sort.by(f) }, label) : label);
  }))),
  h("tbody", {}, rows.map((r) => {
    const below = h("td.below", { colSpan: view.fields.length });
    return [pressed(h("tr", {}, view.fields.map((f, i) => {
      const said = text(f, r[f.name]);
      return h(`td${typeof r[f.name] === "number" && !f.labels ? ".n" : ""}${said || !i ? "" : ".none"}${i && isState(view, f, r[f.name]) ? ".state" : ""}`, { "data-l": i ? labelOf(f) : null }, i ? marked(view, f, r[f.name]) : opener(view, r.id, said || t.empty, below));
    }))), h("tr.under", {}, below)];
  }))));

const block = (view, r) => {
  const box = h("div.block", {});
  const image = view.image && [r[view.image] ?? []].flat()[0];
  box.append(...[image && picture(image, ""), h("div.top", {}, opener(view, r.id, titleOf(view, r), box)), ...view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("p", {}, h("span.dim", {}, labelOf(f)), h("span", {}, marked(view, f, r[f.name]))); })].filter(Boolean));
  // Opened before: it comes last.
  const open = box.querySelector(".details");
  if (open) box.append(open);
  return pressed(box);
};

const cards = (view) => listing(view, (rows) => h("div.blocks", {}, rows.map((r) => block(view, r))));

const feed = (view) => listing(view, (rows) => h("div.days", {}, [...byDay(view, rows)].map(([d, those]) => h("section", {}, h("h4", {}, d ? day(d) : t.empty), those.map((r) => {
  const box = h("div.line.entry", {});
  const [short, long] = [view.fields.slice(1).filter((f) => !["markdown", "file"].includes(f.type)), view.fields.slice(1).filter((f) => ["markdown", "file"].includes(f.type))];
  box.prepend(h("div.top", {}, clock(view, r) && h("time", {}, clock(view, r)), opener(view, r.id, titleOf(view, r), box), besides(view, r, short)), ...long.map((f) => { const said = full(f, r[f.name]); return said ? h("div.long", {}, said) : ""; }));
  return pressed(box);
})))));

function board(view) {
  const el = h("div.board", {});
  const note = h("p.dim", {});
  return {
    el: h("div", {}, el, note),
    show(rows, more) {
      const at = el.scrollLeft;
      const known = new Set(view.columns.map((c) => c.value));
      const other = rows.filter((r) => !known.has(r[view.by]));
      const columns = [...view.columns.map((c) => ({ label: c.label, tone: tone(stateOf(view), c.value), rows: rows.filter((r) => r[view.by] === c.value) })), ...(other.length ? [{ label: t.empty, tone: "c7", rows: other }] : [])];
      el.replaceChildren(...columns.map((c) => h("section", {}, h("h3", {}, h(`i.${c.tone}`, {}), h("span", {}, c.label), !more && h("span.dim", {}, String(c.rows.length))), c.rows.map((r) => block(view, r)))));
      el.scrollLeft = at;
      note.textContent = more ? t.rest : "";
    },
  };
}

/** Records shown as they are, with everything that belongs to them. */
function record(view) {
  const el = h("div.records", {});
  return {
    el,
    show(rows) {
      el.replaceChildren(...(rows.length ? rows.map((r) => {
        const key = `${view.one}/${r.id}`;
        if (!opened.has(key)) opened.set(key, details(view, r.id));
        return h("article", {}, !(rows.length === 1 && view.title?.includes(titleOf(view, r))) && h("h3", {}, titleOf(view, r)), opened.get(key).box);
      }) : [h("p.dim", {}, t.none)]));
    },
  };
}

function progress(view) {
  return listing(view, (rows) => h("div.bars", {}, rows.map((r) => {
    const value = r[view.value] ?? 0;
    const goal = typeof view.goal === "number" ? view.goal : r[view.goal];
    const share = shareOf(view, r);
    const box = h("div", {});
    const m = { unit: view.unit };
    box.prepend(h("span", {}, opener(view, r.id, titleOf(view, r), box)), h("b", {}, `${rounded(value)} / ${measured(m, goal)}`, h("small", {}, share === null ? "" : percent(share))),
      h("i.meter", {}, h("u", { style: `width:${100 * Math.min(1, Math.max(0, share ?? 0))}%` })));
    return pressed(box);
  })));
}

Object.assign(kinds, { table, cards, record, feed, board, progress });
css.push(`
.blocks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15em),1fr));gap:.75em;align-items:start}.block{border:1px solid var(--line);border-radius:11px;padding:.75em .875em;overflow:hidden}.block>img{display:block;width:calc(100% + 1.75em);max-width:none;margin:-.75em -.875em .75em;aspect-ratio:3/2;object-fit:cover}.block>p{display:flex;gap:.75em;justify-content:space-between;margin:.25em 0 0;font-size:.9375em}.block>p .dim{flex:none}.block>p :last-child{text-align:right}.block .details{margin:.75em -.35em -.1em}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(min(15em,78vw),1fr);gap:.75em;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x proximity}.board section{scroll-snap-align:start;background:var(--back);border-radius:12px;padding:.625em}.board h3{padding:.1em .25em .5em;display:flex;align-items:center;gap:.5em}.board h3 .dim{flex:none}.board h3 i{flex:none;width:.6em;height:.6em;border-radius:50%;background:currentColor}.board .block{background:var(--card);margin-top:.5em}
`);
