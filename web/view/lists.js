/* ---- Records as lists of their own kind ---- */
Object.assign(t, ja ? { left: (n) => (n === 0 ? "今日" : n === 1 ? "明日" : n < 0 ? `${-n}日前` : `あと${numbers.format(n)}日`), same: "違うところだけ", stars: (v) => `5つ星のうち${v}`, of: "件", play: "自動で送る", pause: "止める", full: "画面いっぱいに", first: "前", second: "後", slide: "境目を動かす" }
  : { left: (n) => (n === 0 ? "Today" : n === 1 ? "Tomorrow" : n < 0 ? `${-n} days ago` : `in ${numbers.format(n)} days`), same: "Only what differs", stars: (v) => `${v} of 5 stars`, of: "", play: "Go on by itself", pause: "Stop", full: "Fill the screen", first: "Before", second: "After", slide: "Move the edge" });
/** How many days there are from today to a day or a moment. */
const daysTo = (v) => Math.round((Date.parse(dayOf(v)) - Date.parse(today)) / DAYS);
const imageOf = (view, r, key = "image") => [r[view[key]] ?? []].flat()[0];
/** Lines under headings. */
const headed = (view, rows, line, wrap = (lines) => lines) => h("div.days", {}, under(view.by, rows).map((g) => h("section", {}, g.name && h("h4", {}, g.tone && h(`i.spot.${g.tone}`, {}), g.name, h("small", {}, String(g.rows.length))), wrap(g.rows.map(line)))));
const lineOf = (view, r, ...more) => { const box = h("div.line", {}); box.prepend(h("div.top", {}, opener(view, r.id, titleOf(view, r), box), ...more)); return pressed(box); };

const list = (view) => listing(view, (rows) => headed(view, rows, (r) => lineOf(view, r, besides(view, r))));

const countdown = (view) => plain("div.counts", (rows) => rows.map((r) => {
  const n = daysTo(r[view.by]);
  const box = h("div.line", {});
  const words = t.left(n).split(/([\d,.]+)/);
  box.prepend(h("div.count", {}, h(`p${n < 7 ? ".soon" : ""}`, {}, words.length === 3 ? [h("small", {}, words[0]), h("strong", {}, words[1]), h("small", {}, words[2])] : h("strong.word", {}, words[0])), h("div", {}, opener(view, r.id, titleOf(view, r), box), h("div.dim", {}, `${day(dayOf(r[view.by]))} ${clock(view, r)}`, " ", besides(view, r)))));
  return pressed(box);
}));

const timeline = (view) => plain("div.timeline", (rows) => {
  const out = [];
  let past = true, year = "";
  for (const r of rows) {
    const d = dayOf(r[view.by]);
    if (past && d >= today && out.length) out.push(h("div.today1", {}, h("b", {}, t.today)));
    if (d >= today) past = false;
    if (d.slice(0, 4) !== year) out.push(h("h4", {}, dated(new Date(`${d}T00:00Z`), { year: "numeric" }, "UTC"))), (year = d.slice(0, 4));
    const box = h("div.stone", {});
    box.prepend(h(`i.${view.color ? hue(view, r) : past ? "c7" : "c0"}${past ? "" : ".next"}`, {}), h("div", {}, h("time.dim", {}, `${dated(new Date(`${d}T00:00Z`), { month: "short", day: "numeric", weekday: "short" }, "UTC")} ${clock(view, r)}`), h("div", {}, opener(view, r.id, titleOf(view, r), box)), h("div.top", {}, besides(view, r))));
    out.push(pressed(box));
  }
  return out;
});

const PHONE = /^\+?[\d０-９][\d０-９\s().－ー-]{6,}$/;
const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** What can be called or written to is a link. The dashboard asks before it opens. */
const reachable = (f, v) => { const said = text(f, v); return typeof v !== "string" ? said : MAIL.test(v) ? h("a", { href: `mailto:${v}` }, said) : PHONE.test(v) && !DAY.test(v) ? h("a", { href: `tel:${v.normalize("NFKC").replace(/[^\d+]/g, "")}` }, said) : said; };
const contacts = (view) => listing(view, (rows) => headed(view, rows, (r) => {
  const box = h("div.contact", {});
  const id = view.image && imageOf(view, r);
  const name = titleOf(view, r);
  box.prepend(id ? picture(id, "") : h(`span.face.c${[...name].reduce((n, c) => n + c.codePointAt(0), 0) % 7}`, { "aria-hidden": "true" }, h("span", {}, [...name][0])), h("div", {}, opener(view, r.id, name, box), view.fields.slice(1).map((f) => { const said = reachable(f, r[f.name]); return said && h("div", {}, said); })));
  return pressed(box);
}, (lines) => h("div.contacts", {}, lines)));

const menu = (view) => listing(view, (rows) => headed(view, rows, (r) => {
  const box = h("div.dish", {});
  const id = view.image && imageOf(view, r);
  box.prepend(...[id && picture(id, ""), h("div", {}, h("p", {}, opener(view, r.id, titleOf(view, r), box), h("i", {}), h("b", {}, measured(view, r[view.value]))), view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("div.dim", {}, marked(view, f, r[f.name])); }))].filter(Boolean));
  return pressed(box);
}, (lines) => h("div.dishes", {}, lines)));

const starsOf = (v) => h("span.stars", { role: "img", "aria-label": t.stars(numbers.format(v)), style: `--stars:${Math.max(0, Math.min(100, v * 20))}%` }, "★★★★★");
function reviews(view) {
  const top = h("div.score", {});
  const part = listing(view, (rows) => h("div.reviews", {}, rows.map((r) => {
    const box = h("div.review", {});
    const [said, ...others] = view.fields;
    const long = said.type === "markdown" || text(said, r[said.name]).length > 24;
    box.append(h("div.top", {}, typeof r[view.value] === "number" && starsOf(r[view.value]), long ? h("span.names1", {}, opener(view, r.id, others[0] ? text(others[0], r[others[0].name]) || t.empty : day(dayOf(r.createdAt ?? today)), box)) : opener(view, r.id, titleOf(view, r), box), besides(view, r, others.slice(long ? 1 : 0).filter((f) => !["markdown", "file"].includes(f.type)))));
    if (long) box.insertBefore(h("div.long", {}, full(said, r[said.name])), box.children[1]);
    for (const f of others.filter((f) => ["markdown", "file"].includes(f.type))) { const more = full(f, r[f.name]); if (more) box.insertBefore(h("div.long", {}, more), box.querySelector(".details")); }
    return pressed(box);
  })));
  return { ...part, el: h("div", {}, top, part.el), show(rows, more, data) {
    const [all] = data[view.whole] ?? [];
    top.replaceChildren(...(all?.count && typeof all.average === "number" ? [h("strong", {}, numbers.format(Math.round(all.average * 10) / 10)), h("div", {}, starsOf(all.average), h("div.dim", {}, `${numbers.format(all.count)}${t.of}`))] : []));
    part.show(rows, more, data);
  } };
}

const unfolded = new Set();
const faq = (view) => listing(view, (rows) => headed(view, rows, (r) => {
  const said = view.fields.slice(1).map((f) => { const v = full(f, r[f.name]); return v && h("div", {}, v); }).filter(Boolean);
  const box = h("details.ask", { open: unfolded.has(r.id) }, h("summary", {}, titleOf(view, r)), said);
  box.addEventListener("toggle", () => (box.open ? unfolded.add(r.id) : unfolded.delete(r.id)));
  return box;
}));

const gallery = (view) => listing(view, (rows) => h("div.gallery", {}, rows.filter((r) => imageOf(view, r)).map((r) => {
  const box = h("figure", {});
  box.append(picture(imageOf(view, r), titleOf(view, r)), h("figcaption", {}, opener(view, r.id, titleOf(view, r), box), h("div.top", {}, besides(view, r))));
  const open = box.querySelector(":scope>.details");
  if (open) box.append(open);
  return pressed(box);
})));

/** Side by side. What differs stands out, and the rest can be left away. */
function compare(view) {
  let only = false, list = [];
  const frame = h("div.scroll", { tabIndex: 0 });
  const note = h("p.dim", {});
  const button = h("button.small", { type: "button", "aria-pressed": "false", onclick: () => { only = !only; button.setAttribute("aria-pressed", String(only)); draw(); } }, t.same);
  const draw = () => {
    const same = (f) => new Set(list.map((r) => JSON.stringify(r[f.name] ?? null))).size < 2;
    frame.replaceChildren(h("table.plain.versus", {}, h("thead", {}, h("tr", {}, h("td", {}), list.map((r) => h("th", { scope: "col" }, titleOf(view, r))))),
      h("tbody", {}, view.fields.slice(1).filter((f) => list.some((r) => ![null, undefined, ""].includes(r[f.name])) && !(only && same(f))).map((f) => h(`tr${same(f) ? "" : ".differs"}`, {}, h("th", { scope: "row" }, labelOf(f)), list.map((r) => h("td", {}, isState(view, f, r[f.name]) ? marked(view, f, r[f.name]) : full(f, r[f.name]) || "–")))))));
  };
  return { el: h("div", {}, button, frame, note), show(rows, more) { list = rows; button.hidden = rows.length < 2; frame.hidden = !rows.length; note.textContent = !rows.length ? t.none : more ? t.rest : ""; if (rows.length) draw(); } };
}

/** Everything that points to one record, by when it was. */
function history(view) {
  let asked = 0;
  const el = h("div", {});
  const keys = keysOf(view.with.map((w, i) => [w.label, `c${i}`]));
  return { el: h("div", {}, view.with.length > 1 && keys, el), async show([r]) {
    const mine = ++asked;
    if (!r) return el.replaceChildren(h("p.dim", {}, t.none));
    try {
      const all = (await Promise.all(view.with.map((w) => banto.load(w.key, { id: r.id })))).flatMap((rows, i) => rows.map((one) => ({ one, i, w: view.with[i], at: one[view.with[i].on] }))).filter((o) => o.at).sort((a, b) => (wall(b.at) - wall(a.at)));
      if (mine !== asked) return;
      const days = new Map();
      for (const o of all) { const d = dayOf(o.at); days.set(d, [...(days.get(d) ?? []), o]); }
      el.replaceChildren(...(!view.title?.includes(titleOf(view, r)) ? [h("h3", {}, titleOf(view, r))] : []), ...(all.length ? [h("div.days", {}, [...days].map(([d, those]) => h("section", {}, h("h4", {}, day(d)), those.map((o) => {
        const [first, ...others] = o.w.fields;
        return h("div.line", {}, h("div.top", {}, h(`i.spot.c${o.i}`, {}), MOMENT.test(o.at) && h("time", {}, dated(new Date(o.at), { hour: "2-digit", minute: "2-digit" }, zone)), h("b", {}, text(first, o.one[first.name]) || o.w.label), others.map((f) => { const said = text(f, o.one[f.name]); return said && h("span.dim", {}, typeof o.one[f.name] === "number" ? `${labelOf(f)} ${said}` : said); }), view.with.length > 1 && h("span.dim.kind1", {}, o.w.label)));
      }))))] : [h("p.dim", {}, t.empty)]));
    } catch (e) { if (mine === asked) el.replaceChildren(h("p.bad", {}, e.message)); }
  } };
}

/** One in large at a time. On a screen on the wall they go on by themselves. */
function slides(view) {
  let list = [], at = 0, timer, runs = !!view.step;
  const stage = h("div.stage", {});
  const count = h("span.dim", {});
  const go = (by) => { if (list.length) { at = (at + by + list.length) % list.length; draw(); } wait(); };
  const wait = () => { clearTimeout(timer); if (runs && list.length > 1) timer = setTimeout(() => go(1), (view.step ?? 8) * 1000); };
  const play = h("button", { type: "button", onclick: () => { runs = !runs; draw(); wait(); } });
  const el = h("div.slides", { tabIndex: 0 }, stage, h("div.turn", {}, count, h("span.fill1", {}), play, h("span.pair", {}, h("button", { type: "button", "aria-label": t.before, onclick: () => go(-1) }, "‹"), h("button", { type: "button", "aria-label": t.after, onclick: () => go(1) }, "›"))));
  const draw = () => {
    const r = list[at];
    play.textContent = runs ? t.pause : t.play;
    play.hidden = list.length < 2;
    count.textContent = list.length ? `${at + 1} / ${list.length}` : t.none;
    if (!r) return stage.replaceChildren();
    const id = view.image && imageOf(view, r);
    stage.replaceChildren(...[id && picture(id, ""), h("div", {}, h("h3", {}, titleOf(view, r)), view.fields.slice(1).map((f) => { const said = isState(view, f, r[f.name]) ? marked(view, f, r[f.name]) : full(f, r[f.name]); return said && h("div", {}, typeof r[f.name] === "number" ? `${labelOf(f)} ` : "", said); }))].filter(Boolean));
    stage.classList.toggle("wide1", !!id);
  };
  el.addEventListener("keydown", (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); go(by); } });
  let from = null;
  el.addEventListener("touchstart", (e) => (from = e.touches[0].clientX), { passive: true });
  el.addEventListener("touchend", (e) => { const by = e.changedTouches[0].clientX - from; if (Math.abs(by) > 50) go(by < 0 ? 1 : -1); }, { passive: true });
  return { el, show(rows) { const was = list[at]?.id; list = rows; at = Math.max(0, rows.findIndex((r) => r.id === was)); draw(); wait(); } };
}

const pairs = (view) => listing(view, (rows) => h("div.pairs", {}, rows.filter((r) => imageOf(view, r) && imageOf(view, r, "image2")).map((r) => {
  const box = h("figure", {});
  const range = h("input", { type: "range", min: 0, max: 100, value: 50, "aria-label": t.slide });
  const over = h("div.over1", { style: "--cut:50%" }, picture(imageOf(view, r, "image2"), t.second), h("div", {}, picture(imageOf(view, r), t.first)), h("i", {}), h("span", {}, t.first), h("span", {}, t.second), range);
  range.oninput = () => over.style.setProperty("--cut", `${range.value}%`);
  box.append(over, h("figcaption", {}, opener(view, r.id, titleOf(view, r), box), h("div.top", {}, besides(view, r))));
  const open = box.querySelector(":scope>.details");
  if (open) box.append(open);
  return box;
})));

Object.assign(kinds, { list, countdown, timeline, contacts, menu, reviews, faq, gallery, compare, history, slides, pairs });
css.push(`
.days h4 small{font-weight:500;margin-left:.6em}.days h4 .spot{display:inline-block;margin-right:.45em}
.count{display:grid;grid-template-columns:7em 1fr;gap:1em;align-items:center;padding:.5em 0}.count p{margin:0;text-align:right;white-space:nowrap}.count strong{font-size:1.75em;line-height:1.2;letter-spacing:-.02em;font-variant-numeric:tabular-nums;margin:0 .1em}.count .word{font-size:1.35em}.soon{color:var(--alert)}.count .dim .dim{font-size:1em;margin-left:.6em}
.timeline{position:relative}.stone{position:relative;padding:.1em 0 1em 1.75em}.stone::before{content:"";position:absolute;left:.44em;top:.7em;bottom:-.7em;border-left:2px solid var(--line)}.stone:last-child::before{display:none}.stone>i{position:absolute;left:0;top:.45em;width:1em;height:1em;box-sizing:border-box;border-radius:50%;background:currentColor;box-shadow:0 0 0 3px var(--card)}.stone>i.next{background:var(--card);border:3px solid currentColor}.stone .top{display:flex;flex-wrap:wrap;gap:.1em .75em}.timeline h4{padding:.25em 0 .75em}.today1{display:flex;align-items:center;gap:.6em;color:var(--alert);font-size:.875em;margin:0 0 1em}.today1::before,.today1::after{content:"";border-top:2px solid currentColor;flex:0 0 1.3em}.today1::after{flex:1}
.contacts{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,17em),1fr));gap:.25em 1.5em}.contact{display:grid;grid-template-columns:2.75em 1fr;gap:.85em;padding:.6em 0;border-top:1px solid var(--line);align-items:start}.contact>img,.face{width:2.75em;height:2.75em;border-radius:50%;object-fit:cover}.face{display:grid;place-items:center;background:color-mix(in srgb,currentColor 24%,var(--card));font-weight:650}.face span{color:var(--ink)}.contact>.details{grid-column:1/-1}.contact a{overflow-wrap:anywhere}
.dishes{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,20em),1fr));gap:.1em 2.5em}.dish{display:flex;gap:.85em;padding:.6em 0;flex-wrap:wrap}.dish>img{width:4.5em;height:4.5em;border-radius:10px;object-fit:cover}.dish>div:not(.details){flex:1 1 0;min-width:0}.dish p{display:flex;align-items:baseline;margin:0}.dish p i{flex:1;min-width:1em;margin:0 .5em;border-bottom:1.5px dotted color-mix(in srgb,var(--ink) 35%,transparent)}.dish b{white-space:nowrap;font-variant-numeric:tabular-nums}.dish>.details{flex:0 0 100%}
.stars{display:inline-block;letter-spacing:.08em;line-height:1.2;color:transparent;background:linear-gradient(90deg,light-dark(#e69500,#f2b132) var(--stars),color-mix(in srgb,var(--ink) 18%,var(--card)) 0);background-clip:text;-webkit-background-clip:text}.score{display:flex;gap:.9em;align-items:center;margin-bottom:.75em}.score:empty{display:none}.score strong{font-size:2.6em;line-height:1;letter-spacing:-.02em}.review{border-top:1px solid var(--line);padding:.75em 0}.review .top{display:flex;flex-wrap:wrap;gap:.1em .75em;align-items:baseline}.review .long{margin:.3em 0 0;white-space:pre-wrap}.names1 .open{font-weight:500}
.ask{margin:0;border-top:1px solid var(--line)}.ask summary{font-size:1em;color:var(--ink);font-weight:600;padding:.75em 1.75em .75em 0;position:relative;list-style:none}.ask summary::-webkit-details-marker{display:none}.ask summary::after{content:"";position:absolute;right:.4em;top:1.25em;width:.45em;height:.45em;border:solid var(--dim);border-width:0 2px 2px 0;rotate:45deg}.ask[open] summary::after{rotate:-135deg;top:1.45em}.ask>div{padding:0 0 .9em;white-space:pre-wrap}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(46%,13em),1fr));gap:.9em}.gallery figure,.pairs figure{margin:0;min-width:0}.gallery figure>img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:11px}.gallery figcaption{padding-top:.4em}.gallery figure.has{grid-column:1/-1}.gallery .top,.pairs .top{display:flex;flex-wrap:wrap;gap:0 .6em}.gallery figure.has>img{max-width:24em}
.versus{border-collapse:collapse}.versus th[scope=col]{white-space:normal;font-size:1em;color:var(--ink);font-weight:650;text-align:left;vertical-align:bottom}.versus td,.versus th{min-width:7.5em;max-width:18em;vertical-align:top}.versus tbody th,.versus thead td{position:sticky;left:0;background:var(--card);min-width:5em;max-width:8em;white-space:normal;z-index:1;font-weight:500;text-align:left}.versus .differs td{font-weight:600}.versus tr:not(.differs) td{color:var(--dim)}.small{font-size:.875em;min-height:36px;padding:.2em .9em;margin-bottom:.5em}.small[aria-pressed=true]{background:var(--main);color:var(--on-main)}
.kind1{margin-left:auto}.stage{display:grid;gap:1em 2em;align-items:center;min-height:min(60vh,24em);background:var(--back);border-radius:14px;padding:1.25em}.stage.wide1{grid-template-columns:repeat(auto-fit,minmax(min(100%,18em),1fr))}.stage>img{width:100%;max-height:70vh;object-fit:contain;border-radius:10px}.stage h3{font-size:1.9em;line-height:1.35;margin-bottom:.3em}.stage>div{font-size:1.15em}.slides .turn{margin-top:.6em}.fill1{flex:1}.slides .turn button:not([aria-label]){font-size:.875em}
.pairs{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,22em),1fr));gap:1.25em}.over1{position:relative;border-radius:11px;overflow:hidden;aspect-ratio:4/3}.over1 img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.over1>div{position:absolute;inset:0;clip-path:inset(0 calc(100% - var(--cut)) 0 0)}.over1>i{position:absolute;top:0;bottom:0;left:var(--cut);width:3px;margin-left:-1.5px;background:#fff;box-shadow:0 0 4px #0008}.over1>i::after{content:"⇔";position:absolute;top:50%;left:50%;translate:-50% -50%;width:2.2em;height:2.2em;display:grid;place-items:center;border-radius:50%;background:#fff;color:#222;font-style:normal;box-shadow:0 1px 5px #0006}.over1>span{position:absolute;top:.6em;left:.6em;padding:.05em .6em;border-radius:1em;background:#000a;color:#fff;font-size:.8125em}.over1>span~span{left:auto;right:.6em}.over1 input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:ew-resize;margin:0;min-height:0}.over1:has(input:focus-visible){outline:3px solid var(--main)}.pairs figcaption{padding-top:.4em}
`);
