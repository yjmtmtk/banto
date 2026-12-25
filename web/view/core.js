/*
 * What the displays of the plugin `view` share. src/plugins/view/draw.ts puts this together with the files the displays on the page need,
 * inside one function, and says in #view what to show. So they all see each other's names, and page.js comes last.
 * Data only ever goes in as text, but for Markdown, which the workspace has made harmless HTML of.
 */
const main = document.querySelector("main");
const { zone, today, views } = JSON.parse(document.querySelector("#view").textContent);
const lang = banto.lang || "en";
const ja = /^ja\b/i.test(lang);
const t = ja
  ? { yes: "はい", no: "いいえ", count: "件数", none: "表示するものがありません", noHit: "見つかりません", search: "探す", more: "もっと見る", rest: "ほかにもあります", restSearch: "ほかにもあります。言葉で探せます", empty: "なし", unknown: "（不明）", table: "数字で見る", before: "前へ", after: "次へ", today: "今日", total: "合計", other: "そのほか", spans: { day: "1日", week: "1週間", month: "5週間", calendar: "1か月", quarter: "3か月", year: "1年" }, span: "期間", close: "閉じる", to: "〜", loading: "読み込んでいます", file: "ファイルを開く", createdAt: "作成", updatedAt: "更新", createdBy: "作成した人", updatedBy: "更新した人" }
  : { yes: "Yes", no: "No", count: "Count", none: "Nothing to show", noHit: "Nothing found", search: "Search", more: "Show more", rest: "There is more", restSearch: "There is more. Search to find it", empty: "None", unknown: "(unknown)", table: "Show the numbers", before: "Back", after: "On", today: "Today", total: "Total", other: "Other", spans: { day: "Day", week: "Week", month: "5 weeks", calendar: "Month", quarter: "3 months", year: "Year" }, span: "Span", close: "Close", to: " – ", loading: "Loading", file: "Open the file", createdAt: "Created", updatedAt: "Updated", createdBy: "Created by", updatedBy: "Updated by" };
const h = (tag, props, ...children) => {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props || {})) if (v !== null && v !== undefined && v !== false) k.startsWith("on") ? el.addEventListener(k.slice(2), v) : k in el ? (el[k] = v) : el.setAttribute(k, v);
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
  return el;
};
const s = (tag, props, ...children) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};

/* ---- Values as people write them ---- */
const numbers = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
const short = new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 });
const thisYear = today.slice(0, 4);
const forms = new Map();
const dated = (value, form, timeZone) => {
  const key = JSON.stringify([form, timeZone]);
  if (!forms.has(key)) forms.set(key, new Intl.DateTimeFormat(lang, { ...form, timeZone }));
  return forms.get(key).format(value);
};
const DAY = /^\d{4}-\d\d-\d\d$/;
const MONTH = /^\d{4}-\d\d$/;
const MOMENT = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const dayOf = (v) => (DAY.test(v) ? v : new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date(v)));
const year = (v) => (dayOf(v).startsWith(thisYear) ? {} : { year: "numeric" });
const day = (v) => dated(new Date(`${v}T00:00Z`), { ...year(v), month: "short", day: "numeric", weekday: "short" }, "UTC");
const month = (v, form = v.startsWith(thisYear) ? { month: "short" } : { year: "numeric", month: "short" }) => dated(new Date(`${v}-01T00:00Z`), form, "UTC");
const moment = (v) => dated(new Date(v), { ...year(v), month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }, zone);
const nameOf = (v) => (v && typeof v === "object" ? v.name || t.unknown : v);
/** Any value of a field as text. What was computed has no type of its own, so its value says what it is. */
function text(field, v) {
  if (v === null || v === undefined || v === "") return "";
  if (Array.isArray(v)) return field.type === "list" ? v.map((line) => (field.fields || []).map((f) => text(f, line[f.name])).filter(Boolean).join("  ")).join("\n") : v.map((one) => text(field, one)).join(lang.startsWith("ja") ? "、" : ", ");
  if (field.labels) return field.labels[v] ?? String(v);
  if (typeof v === "boolean") return v ? t.yes : t.no;
  if (typeof v === "number") return field.type === "weekday" ? dated(new Date(Date.UTC(2024, 0, v)), { weekday: "long" }, "UTC") : numbers.format(v);
  if (typeof v === "object") return String(nameOf(v));
  if (!["text", "markdown", "select"].includes(field.type)) {
    if (DAY.test(v)) return day(v);
    if (MOMENT.test(v)) return moment(v);
  }
  return String(v);
}
/** What a value can be. Yes and no are options too. */
const optionsOf = (f) => f.options ?? [true, false];
/** The color of a value goes by its place among the options, so it is the same in every display. */
const tone = (f, v) => { if (f && !f.options) return v ? "c2" : "c1"; const i = f ? (f.options ?? []).indexOf(v) : 0; return i < 0 || i > 6 ? "c7" : `c${i}`; };
/** What says how a record stands has a mark in its color: what the display is colored by, or else its first field with states. */
const stateOf = (view) => (view.state ??= (view.show === "board" ? view.all.find((f) => f.name === view.by) : view.color ?? view.fields.find((f) => f.type === "select")) ?? { name: null });
const isState = (view, f, v) => stateOf(view).name === f.name && typeof v === "string" && v !== "";
const marked = (view, f, v) => (isState(view, f, v) ? h("span.tag", {}, h(`i.${tone(stateOf(view), v)}`, {}), text(f, v)) : text(f, v));
const labelOf = (f) => f.label ?? t[f.name] ?? f.name;
const isNumber = (rows, f) => rows.some((r) => typeof r[f.name] === "number") && !f.labels;
const picture = (id, alt) => {
  const img = h("img", { alt, loading: "lazy" });
  banto.file(id).then((url) => {
    img.onerror = () => img.replaceWith(h("a", { href: url }, t.file));
    img.src = url;
  }, () => img.remove());
  return img;
};

/** A value with everything in it: Markdown laid out, files as pictures. Nothing where there is nothing. */
function full(f, v) {
  const files = f.type === "file" ? [v ?? []].flat() : [];
  if (files.length) return files.map((file) => picture(file, labelOf(f)));
  const said = f.type === "file" ? "" : text(f, v);
  return said && f.type === "markdown" ? h("div.text", { innerHTML: said }) : said;
}

/**
 * What may be wider than the page. A phone shows no scrollbar, so the edge behind which there is more fades.
 * With `.free1` the left one does too. Elsewhere names stand there, which stay.
 */
function scrolled(tag, ...inner) {
  const el = h(tag, { tabIndex: 0 }, ...inner);
  const look = () => {
    el.classList.toggle("more1", el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    el.classList.toggle("less1", el.scrollLeft > 2);
  };
  el.addEventListener("scroll", look, { passive: true });
  new ResizeObserver(look).observe(el);
  new MutationObserver(look).observe(el, { childList: true });
  return el;
}
/** Whatever is now comes in sight, but only when it is not. */
const inSight = (frame, el) => (frame.scrollLeft = el && el.offsetLeft + el.offsetWidth > frame.clientWidth ? el.offsetLeft + el.offsetWidth / 2 - frame.clientWidth / 2 : 0);

/** What belongs to a record, such as the lines of an invoice. Where it is narrow each folds up, with its amount beside its name. sum is the field to add up. */
function linesOf(fields, rows, sum) {
  const amounts = fields.map((f) => isNumber(rows, f));
  const main = sum ? fields.findIndex((f) => f.name === sum.name) : amounts.lastIndexOf(true);
  const cls = (i) => `${amounts[i] ? ".n" : ""}${i && i === main ? ".state" : ""}`;
  return h("table.lines", {}, h("thead", {}, h("tr", {}, fields.map((f, i) => h(`th${cls(i)}`, { scope: "col" }, labelOf(f))))),
    h("tbody", {}, rows.map((r) => h("tr", {}, fields.map((f, i) => { const said = text(f, r[f.name]); return h(`td${cls(i)}${said || !i ? "" : ".none"}`, { "data-l": i ? labelOf(f) : null }, said); }))),
      sum && h("tr.whole1", {}, h("th", { colSpan: Math.max(1, main), scope: "row" }, t.total), h("td.n.state", {}, h("b", {}, measured(sum, Number(rows.reduce((n, r) => n + Number(r[sum.name] ?? 0), 0).toPrecision(12))))), fields.slice(main + 1).map(() => h("td.none", {})))));
}

/* ---- One record, on a tap ---- */
const opened = new Map();
/** What is open stays open when the data comes anew, and is read anew too. */
function details(view, id) {
  const box = h("div.details", {});
  const own = view.with ?? [];
  const read = () => Promise.all([view.one, ...own.map((w) => w.key)].map((key) => banto.load(key, { id }))).then(([[record], ...theirs]) => {
    if (!record) return box.replaceChildren(h("p.dim", {}, t.noHit));
    box.replaceChildren(h("dl", {}, view.all.map((f) => {
      const said = isState(view, f, record[f.name]) ? marked(view, f, record[f.name]) : full(f, record[f.name]);
      return said && [h("dt", {}, labelOf(f)), h("dd", {}, said)];
    })), ...own.map((w, i) => h("section", {}, h("h4", {}, w.label), !theirs[i].length ? h("p.dim", {}, t.empty) : linesOf(w.fields, theirs[i]), theirs[i].length === 100 && h("p.dim", {}, t.rest))));
  }, (e) => box.replaceChildren(h("p.bad", {}, e.message)));
  box.append(h("p.dim", {}, t.loading));
  read();
  return { box, read };
}
/** A button that opens a record under itself. host is where the details go. */
function opener(view, id, label, host) {
  const key = `${view.one}/${id}`;
  const button = h("button.open", { type: "button", "aria-expanded": String(opened.has(key)) }, label);
  if (opened.has(key)) host.append(opened.get(key).box);
  button.onclick = () => {
    if (opened.has(key)) { opened.get(key).box.remove(); opened.delete(key); }
    else { const one = details(view, id); opened.set(key, one); host.append(one.box); }
    button.setAttribute("aria-expanded", String(opened.has(key)));
    host.classList.toggle("has", opened.has(key));
  };
  host.classList.toggle("has", opened.has(key));
  return button;
}
/** The whole of a row or a card can be pressed, not only the name in it. What is selected to be copied is no press. */
const pressed = (el) => {
  el.classList.add("press");
  el.addEventListener("click", (e) => { if (!e.target.closest("button,a,.details,summary") && !String(getSelection())) el.querySelector(".open").click(); });
  return el;
};
const titleOf = (view, r) => text(view.fields[0], r[view.fields[0].name]) || t.empty;

/* ---- Lists ---- */
const PAGE = 30;
/** Search and "more" around a table or cards. While everything is here, the page looks itself. Otherwise the workspace is asked. */
function listing(view, paint) {
  const area = h("div", {});
  const note = h("p.dim", { role: "status" });
  const field = h("input", { type: "search", placeholder: t.search, "aria-label": t.search, hidden: true });
  const further = h("button", { type: "button", hidden: true }, t.more);
  let rows = [], found = null, whole = true, shown = PAGE, sort = null, asked = 0, timer;
  const draw = () => {
    const words = field.value.trim().toLowerCase();
    let list = found ?? (words ? rows.filter((r) => view.fields.some((f) => text(f, r[f.name]).toLowerCase().includes(words))) : rows);
    if (sort) {
      const key = (r) => { const v = r[sort.name]; return v && typeof v === "object" ? text(sort, v) : v; };
      const order = new Intl.Collator(lang, { numeric: true });
      list = [...list].sort((a, b) => {
        const [x, y] = [key(a), key(b)];
        if ((x ?? "") === "" || (y ?? "") === "") return ((x ?? "") === "") - ((y ?? "") === "");
        return (typeof x === "number" && typeof y === "number" ? x - y : order.compare(String(x), String(y))) * (sort.down ? -1 : 1);
      });
    }
    // A part of what there is cannot be put in order here.
    area.replaceChildren(...(list.length ? [paint(list.slice(0, shown), rows, whole && !found ? { now: sort, by: (f) => { sort = sort?.name === f.name ? (sort.down ? null : { ...f, down: true }) : { ...f, down: false }; draw(); } } : null)] : []));
    further.hidden = list.length <= shown;
    note.textContent = !list.length ? (words ? t.noHit : t.none) : further.hidden && !whole && !words ? (field.hidden ? t.rest : t.restSearch) : "";
  };
  /** What is written in the records, and what they show of others: names and labels. */
  const ask = async (words) => {
    const said = (labels) => Object.keys(labels ?? {}).find((v) => labels[v].toLowerCase().includes(words.toLowerCase()));
    const meant = Object.fromEntries(view.fields.filter((f) => view.labelled?.[f.name]).map((f) => [view.labelled[f.name], said(f.labels) ?? ""]));
    const all = await Promise.all([banto.load(view.key, { q: words }), view.find ? banto.load(view.find, { q: words, ...meant }) : []]);
    return [...new Map(all.flat().map((r) => [r.id, r])).values()];
  };
  const look = async () => {
    const mine = ++asked;
    const words = field.value.trim();
    try {
      const got = !whole && words ? await ask(words) : null;
      if (mine === asked) { found = got; draw(); }
    } catch (e) { note.textContent = e.message; }
  };
  field.oninput = () => { shown = PAGE; clearTimeout(timer); if (whole) { found = null; draw(); } else timer = setTimeout(look, 250); };
  further.onclick = () => { shown += PAGE; draw(); };
  return {
    el: h("div", {}, field, area, note, further),
    show(data, more) { rows = data; whole = !more; if (whole) found = null; if (!whole) sort = null; field.hidden = !field.value && whole && rows.length <= 8; draw(); if (!whole && field.value.trim()) look(); },
  };
}

/* ---- What several displays use ---- */

/** How much of its goal a record has reached, from 0 to 1 and beyond. Without a goal nobody can say. */
const shareOf = (view, r) => { const goal = typeof view.goal === "number" ? view.goal : r[view.goal]; return typeof goal === "number" && goal > 0 ? (r[view.value] ?? 0) / goal : null; };

const percent = (share) => `${Math.floor(share * 100 + 1e-9)}%`;

const HOUR = 3_600_000;

const DAYS = 24 * HOUR;

const byDay = (view, rows) => rows.reduce((m, r) => { const v = r[view.by]; const d = typeof v === "string" && (DAY.test(v) || MOMENT.test(v)) ? dayOf(v) : ""; if (!m.has(d)) m.set(d, []); m.get(d).push(r); return m; }, new Map());

const clock = (view, r) => (view.timed && MOMENT.test(r[view.by] ?? "") ? dated(new Date(r[view.by]), { hour: "2-digit", minute: "2-digit" }, zone) : "");

const local = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" });

/** A day or a moment as the clocks here show it, as a number to reckon with. */
const wall = (v) => (typeof v !== "string" ? NaN : DAY.test(v) ? Date.parse(`${v}T00:00Z`) : MOMENT.test(v) ? Date.parse(`${local.format(new Date(v)).replace(" ", "T")}Z`) : NaN);

const iso = (at) => new Date(at).toISOString().slice(0, 10);

/** Something that has to follow its width, such as a week that shows one day on a phone. */
const fitting = (el, again) => { let width = 0; new ResizeObserver(([{ contentRect }]) => { if (Math.abs(contentRect.width - width) < 1) return; const first = !width; width = contentRect.width; if (!first) requestAnimationFrame(again); }).observe(el); };

const hue = (view, r) => tone(view.color, r[view.color?.name]);

const legend = (view, items) => { const used = new Set(items.map(({ r }) => r[view.color?.name])); return view.color ? [h("p.keys", {}, optionsOf(view.color).filter((o) => used.has(o)).map((o) => h("span", {}, h(`i.${tone(view.color, o)}`, {}), text(view.color, o))))] : []; };

const legendOf = (view) => (view.color ? legend(view, optionsOf(view.color).map((o) => ({ r: { [view.color.name]: o } }))) : []);

const time = (at) => dated(new Date(at), { hour: "numeric", minute: "2-digit" }, "UTC");

const place = (v) => v && (typeof v === "object" ? v.id : String(v));

// Of an average of thousands nobody wants the decimals.
const rounded = (v) => numbers.format(Math.abs(v) >= 1000 ? Math.round(v) : Math.abs(v) >= 100 ? Math.round(v * 10) / 10 : v);

const measured = (m, v) => (v === null || v === undefined ? "–" : typeof v !== "number" ? text({ type: "" }, v) : `${rounded(v)}${m.unit && (/^[%\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(m.unit) ? "" : " ")}${m.unit}`);

/** An amount where there is little room: whole, or else in short, or else not at all. A number that is cut off says something else. */
const fitted = (m, v, room) => [measured(m, v), typeof v === "number" && `${short.format(v)}${m.unit ?? ""}`, typeof v === "number" && short.format(v)].find((said) => said && wideOf(said) <= room) ?? "";

const measureName = (m) => m.label ?? t.count;

const asTable = (view, rows) => h("details", {}, h("summary", {}, t.table), scrolled("div.scroll", h("table.plain", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, view.by.label ?? ""), view.measures.map((m) => h("th.n", { scope: "col" }, measureName(m))))), h("tbody", {}, [...rows].map((r) => h("tr", {}, h("td", {}, groupName(view, r)), view.measures.map((m) => h("td.n", {}, measured(m, r[m.name])))))))));

/** One record out of a picture: it opens at the place where it was pressed. */
function picker(view) {
  const el = h("div.sheet", { role: "dialog", hidden: true });
  let id = null;
  const bars = () => [...(el.parentElement?.querySelectorAll("[data-id]") ?? [])];
  const mark = () => bars().forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  const close = (back) => {
    if (!id) return;
    const was = bars().find((b) => b.dataset.id === id);
    opened.delete(`${view.one}/${id}`);
    id = null;
    el.hidden = true;
    el.replaceChildren();
    el.parentElement.style.minHeight = "";
    mark();
    if (back) was?.focus({ preventScroll: true });
  };
  const fit = () => { if (id) el.parentElement.style.minHeight = `${el.offsetTop + el.offsetHeight + 8}px`; };
  new ResizeObserver(fit).observe(el);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(true); });
  document.addEventListener("click", (e) => { if (id && e.target.isConnected && !el.contains(e.target) && !e.target.closest("[data-id]")) close(); });
  return {
    el, mark, clear: () => close(),
    press: (r, bar) => {
      const same = id === r.id;
      close();
      if (same) return;
      id = r.id;
      const one = details(view, id);
      opened.set(`${view.one}/${id}`, one);
      el.hidden = false;
      el.setAttribute("aria-label", titleOf(view, r));
      el.replaceChildren(h("div.top", {}, h("h4", {}, titleOf(view, r)), h("button", { type: "button", "aria-label": t.close, onclick: () => close(true) }, "×")), one.box);
      const [frame, at] = [el.parentElement.getBoundingClientRect(), bar.getBoundingClientRect()];
      el.style.top = `${at.bottom - frame.top + 6}px`;
      el.style.left = `${Math.max(0, Math.min(at.left - frame.left, frame.width - el.offsetWidth))}px`;
      mark();
      fit();
      requestAnimationFrame(() => el.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    },
  };
}

/** Months and days without a record are missing in the answer. A chart over time has to show them. */
function between(keys) {
  const unit = keys.length > 1 ? (keys.every((k) => MONTH.test(k)) ? "month" : keys.every((k) => DAY.test(k)) ? "day" : null) : null;
  if (!unit) return keys;
  const out = [];
  const at = new Date(`${keys[0]}${unit === "month" ? "-01" : ""}T00:00Z`);
  for (let n = 0; n < 800; n++) {
    const key = at.toISOString().slice(0, unit === "month" ? 7 : 10);
    out.push(key);
    if (key === keys.at(-1)) return out;
    unit === "month" ? at.setUTCMonth(at.getUTCMonth() + 1) : at.setUTCDate(at.getUTCDate() + 1);
  }
  return keys;
}

const groupName = (view, r, brief) => {
  const v = r[view.by.name];
  if (view.names) return view.names(v, brief);
  if (typeof v === "string" && MONTH.test(v)) return month(v);
  if (typeof v === "string" && DAY.test(v) && brief) return dated(new Date(`${v}T00:00Z`), { month: "numeric", day: "numeric" }, "UTC");
  return text({ ...view.by, type: view.by.type === "text" ? "" : view.by.type }, v) || t.empty;
};

/** Whatever is pressed in it opens below itself. */
const pickable = (view, ...inner) => { const pick = picker(view); return { pick, el: h("div.holder", {}, inner, pick.el) }; };
/** What makes something in a picture open its record: its id, and the press by finger, mouse or key. */
const opens = (pick, r) => ({ "data-id": r.id, "aria-pressed": "false", onclick: (e) => pick.press(r, e.currentTarget) });
/** A display that is drawn anew from its rows each time, with a word below when there is nothing or more. whole says that it shows by itself what is left. */
function plain(tag, paint, whole) {
  const [el, note] = [h(tag, {}), h("p.dim", { role: "status" })];
  return {
    el: h("div", {}, el, note), box: el,
    show(rows, more, data) {
      const made = [paint(rows, data, el)].flat(3).filter((one) => one !== null && one !== undefined && one !== false && one !== "");
      el.replaceChildren(...made);
      note.textContent = !made.length ? t.none : more && !whole ? t.rest : "";
    },
  };
}
/** A picture that is drawn for the width there is, and again when that changes. */
function sized(draw) {
  const el = h("div.chart", {});
  let width = 0;
  let known = false;
  const paint = () => { if (width && known && !el.hidden) draw(el, width, parseFloat(getComputedStyle(el).fontSize)); };
  new ResizeObserver(([{ contentRect }]) => { if (Math.floor(contentRect.width) !== width) { width = Math.floor(contentRect.width); requestAnimationFrame(paint); } }).observe(el);
  // Before the first records there is nothing to draw, however wide it is.
  const again = () => { known = true; paint(); };
  return { el, again };
}
const svgOf = (width, height, label) => s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": label ?? "" });
/** About how wide a text is, in the size of its letters. */
const wideOf = (text) => [...String(text)].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58), 0);
/** As much of a text as there is room for. */
const cutTo = (text, room) => { if (wideOf(text) <= room) return text; let out = ""; for (const c of text) { if (wideOf(`${out}${c}…`) > room) break; out += c; } return out ? `${out}…` : ""; };
/** The numbers along an axis: in short as soon as one of them is large. */
const alongAxis = (ticks) => { const form = Math.max(...ticks.map(Math.abs)) >= 10_000 ? short : numbers; return ticks.map((v) => form.format(v)); };
/** Names with their colors. */
const keysOf = (names) => h("p.keys", {}, names.map(([name, tone]) => h("span", {}, h(`i.${tone}`, {}), name)));
/** All the records, when the first question did not bring them. At some thousands it stops. */
const PAGES_MAX = 10;
async function everyone(view, rows, more) {
  const all = [...rows];
  for (let page = 0; more && page < PAGES_MAX; page++) {
    const next = await banto.load(view.rest, { after: all.at(-1).id });
    all.push(...next);
    more = next.length === rows.length;
  }
  return { all, more };
}
/** Shows it again with every record, when the first question did not bring them. */
const whole = (view, part) => {
  let asked = 0;
  return { ...part, async show(rows, more, data) {
    const mine = ++asked;
    if (!more) return part.show(rows, false, data);
    const { all, more: still } = await everyone(view, rows, more);
    if (mine === asked) part.show(all, still, data);
  } };
};
const complete = (view, tag, paint) => whole(view, plain(tag, paint));
/** Records laid out as a picture, each of which opens where it is pressed. draw(rows, pick) gives what stands in the frame, or nothing. Then comes `after`, when it is on the page. */
function laidOut(view, tag, draw, { keys, after } = {}) {
  const frame = tag.includes("scroll") ? scrolled(tag) : h(tag, {});
  const { pick, el } = pickable(view, keys, frame);
  const note = h("p.dim", { role: "status" });
  return { el: h("div", {}, el, note), show(rows, more) {
    const made = rows.length ? draw(rows, pick) : [];
    frame.replaceChildren(...made.flat(3).filter(Boolean));
    after?.(frame);
    pick.mark();
    note.textContent = !made.length ? t.none : more ? t.rest : "";
  } };
}
/** A picture that is drawn for its width. read(rows, more, data) makes of what came what draw(it, box, width, size) needs, a list. An empty one is nothing to show. */
function pictured(view, read, draw, { pick, keys, below } = {}) {
  let list = [];
  const { el, again } = sized((box, width, size) => { if (list.length) { box.replaceChildren(draw(list, width, size, pick?.pick)); pick?.pick.mark(); } });
  const [under, note] = [h("div", {}), h("p.dim", { role: "status" })];
  pick?.el.prepend(el);
  return { el: h("div", {}, keys, pick?.el ?? el, under, note), show(rows, more, data) {
    list = read(rows, more, data);
    el.hidden = !list.length;
    const open = under.querySelector("details")?.open;
    under.replaceChildren(...(list.length && below ? [below(rows, list)] : []));
    if (open && under.firstChild) under.firstChild.open = true;
    note.textContent = !list.length ? t.none : more || list.more ? t.rest : "";
    again();
  } };
}
/** A value in small. A number says what it is of, since nothing else does. */
const sayOf = (view, f, v) => { const said = text(f, v); return said && [typeof v === "number" && f.type !== "weekday" && !f.labels ? `${labelOf(f)} ` : "", marked(view, f, v)]; };
/** What stands beside the name. */
const besides = (view, r, fields = view.fields.slice(1)) => fields.map((f) => { const said = sayOf(view, f, r[f.name]); return said && h("span.dim", {}, said); });
/** What stands below the name in a small box, each in a line. */
const smalls = (view, r, fields = view.fields.slice(1)) => fields.map((f) => { const said = sayOf({ ...view, state: { name: null } }, f, r[f.name]); return said && h("small", {}, said); });
/** One record in a line: what leads it, such as a time, then its name, and beside it, or on a phone below it, whatever else there is. */
function lineOf(view, r, lead, meta = besides(view, r), tag = "div.line") {
  const box = h(tag, {});
  box.prepend(h("div.top", {}, lead, h("div.body1", {}, opener(view, r.id, titleOf(view, r), box), meta.some(Boolean) && h("div.meta", {}, meta))));
  return pressed(box);
}
/** The name of a row. Short ones are not broken in two. */
const rowName = (name) => h(`th${wideOf(name) <= 8 ? ".short1" : ""}`, { scope: "row" }, name);
/** The largest, one below the other. */
const ranking = (list, start = 1) => h("ol.rank", { start }, list.map(([name, said]) => h("li", {}, h("span", {}, name), h("b", {}, said))));
/** What is pressed or pointed at in cells is said above them. */
const telling = (box, says, usual) => {
  const say = (e) => { const cell = e.target.closest("[data-says]"); if (cell) says.textContent = cell.dataset.says; };
  box.addEventListener("pointerover", say);
  box.addEventListener("click", say);
  box.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") says.textContent = usual(); });
};
/** Records under what they have in common: in the order of the options of a select, or else as they come. */
function under(by, rows) {
  const all = new Map();
  for (const r of rows) for (const v of by ? [r[by.name] ?? null].flat() : [null]) { const id = place(v) ?? ""; if (!all.has(id)) all.set(id, { id, name: by ? text(by, v) || t.empty : "", tone: by?.options ? tone(by, v) : null, rows: [] }); all.get(id).rows.push(r); }
  const list = [...all.values()];
  if (by?.options) list.sort((a, b) => (by.options.indexOf(a.id) + 1 || 99) - (by.options.indexOf(b.id) + 1 || 99));
  return list;
}

/** Small months beside each other, with whatever is wanted on each day. */
const yearOf = (from, to, cell) => {
  const out = [];
  for (let m = from; m < to; ) {
    const next = new Date(`${m}T00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const days = Array.from({ length: Math.round((next - Date.parse(m)) / DAYS) }, (_, i) => iso(Date.parse(m) + i * DAYS));
    out.push(h("section", {}, h("h4", {}, month(m.slice(0, 7))), h("div", {}, days.map((d, i) => { const el = cell(d); if (!i) el.style.gridColumnStart = new Date(`${d}T00:00Z`).getUTCDay() + 1; return el; }))));
    m = iso(next);
  }
  return h("div.year", {}, out);
};
/** Back and on, with a name between them. */
const turner = (go) => { const head = h("h3", { "aria-live": "polite" }); const arrow = (by, label, sign) => h("button", { type: "button", "aria-label": label, onclick: () => go(by) }, sign); return { head, el: h("div.turn", {}, head, h("span.pair", {}, arrow(-1, t.before, "‹"), arrow(1, t.after, "›"))) }; };

/** Each file of displays adds its own to these: how they are drawn, and their styles. */
const kinds = {};
const css = [];
css.push(`
.bars .rail{position:relative;height:14px;background:linear-gradient(var(--line),var(--line)) center/100% 2px no-repeat;margin:0 6px;flex:0 0 calc(100% - 12px)}.bars .rail u{position:absolute;top:5px;height:4px;min-width:0;background:color-mix(in srgb,var(--main) 45%,var(--card));border-radius:0}.rail s{position:absolute;width:12px;height:12px;top:1px;margin-left:-6px;border-radius:50%;background:currentColor;box-shadow:0 0 0 2px var(--card)}
svg .ink{fill:var(--ink)}svg .strong{font-weight:600}svg text.halo{paint-order:stroke;stroke:var(--card);stroke-width:4px;stroke-linejoin:round}.spot1,.node{fill:currentColor}.down{color:var(--alert)}
.turn{display:flex;align-items:center;gap:.5em;margin-bottom:.5em}.turn h3{flex:1}.turn button{min-width:44px;font-size:1.25em;line-height:1}.pair{display:flex;gap:2px}.pair button:first-child{border-radius:11px 4px 4px 11px}.pair button:last-child{border-radius:4px 11px 11px 4px}.holder{position:relative}
.year{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.25em 1.25em}@container(min-width:31em){.year{grid-template-columns:repeat(3,minmax(0,1fr))}}@container(min-width:40em){.year{grid-template-columns:repeat(4,minmax(0,1fr))}}@container(min-width:66em){.year{grid-template-columns:repeat(6,minmax(0,1fr))}}.year h4{padding:.5em 0 .3em}.year section>div{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
svg [data-id]{cursor:pointer}svg [data-id][aria-pressed=true]{stroke:var(--ink);stroke-width:2}.press1{all:unset;cursor:pointer}.press1:focus-visible{outline:3px solid var(--main);outline-offset:2px}
.view+.view{margin-top:1.5em}h2,h3,h4{margin:0;line-height:1.5}h2{font-size:1em;margin-bottom:.5em}h3{font-size:1em}h4{font-size:.875em;color:var(--dim);padding:.75em 0 .1em}p{margin:.5em 0}.dim{font-size:.875em}p:empty{display:none}[hidden]{display:none!important}
input[type=search]{width:100%;margin-bottom:.5em}.open{all:unset;cursor:pointer;font-weight:600;border-radius:4px;overflow-wrap:anywhere}.open:focus-visible{outline:3px solid var(--main);outline-offset:2px}
.open::after{content:"";display:inline-block;width:.4em;height:.4em;margin:0 .2em .2em .5em;border:solid var(--dim);border-width:0 1.5px 1.5px 0;rotate:45deg}.open[aria-expanded=true]::after{rotate:-135deg;margin-bottom:-.05em}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th{font-size:.875em;color:var(--dim);font-weight:500;white-space:nowrap}th button{all:unset;cursor:pointer}th button:focus-visible{outline:3px solid var(--main)}th[aria-sort] button{color:var(--ink);font-weight:650}th[aria-sort=ascending] button::after{content:" ↑"}th[aria-sort=descending] button::after{content:" ↓"}
td,th{padding:.55em 1.25em .55em 0;vertical-align:baseline}td:last-child,th:last-child{padding-right:0}td.below{padding:0;border:0}td.below.has{padding-bottom:.75em;border-bottom:1px solid var(--line)}
.details{margin:.25em 0;padding:.75em .875em;border-radius:10px;background:var(--back)}.details dl{display:grid;grid-template-columns:fit-content(40%) 1fr;gap:.4em 1em;margin:0}.details{container-type:inline-size}@container(max-width:17em){.details dl{grid-template-columns:1fr;gap:0}.details dt:not(:first-child){margin-top:.4em}}.details dt{color:var(--dim);font-size:.875em;line-height:1.85}.details dd{margin:0;white-space:pre-wrap}.details img{display:block;max-height:20em;border-radius:8px}
.tag{display:inline-flex;align-items:center;gap:.4em;white-space:nowrap}.tag i,.spot{flex:none;width:.6em;height:.6em;border-radius:50%;background:currentColor;align-self:center}
.sheet{position:absolute;z-index:5;width:min(100%,24em);padding:.35em .875em .75em;border-radius:14px;background:var(--card);border:1px solid var(--line);box-shadow:0 1px 2px #0002,0 12px 32px #0003}.sheet .top{display:flex;align-items:center;justify-content:space-between;gap:.5em}.sheet h4{padding:0;font-size:1em;color:var(--ink)}.sheet .top button{background:none;border:0;min-width:44px;margin-right:-.6em;font-size:1.4em;line-height:1;color:var(--dim);font-weight:400}.sheet .details{margin:0;padding:0;background:none}
@media(hover:hover){.press{cursor:pointer}tr.press:hover td{background:color-mix(in srgb,var(--ink) 3.5%,transparent)}.block.press:hover{border-color:color-mix(in srgb,var(--ink) 30%,transparent)}.press:has(.details:hover){cursor:auto}}
@media(prefers-reduced-motion:no-preference){.fresh .bars u{animation:wide .6s cubic-bezier(.2,.7,.2,1) backwards;transform-origin:left}.fresh .columns{animation:high .6s cubic-bezier(.2,.7,.2,1) backwards;transform-box:fill-box;transform-origin:bottom}.fresh .stroke{stroke-dasharray:1;animation:draw .8s ease-out backwards}.fresh .wash{animation:fade .8s ease-in backwards}.sheet{animation:fade .12s}}@keyframes wide{from{transform:scaleX(0)}}@keyframes high{from{transform:scaleY(0)}}@keyframes draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}@keyframes fade{from{opacity:0}}.names{display:none}
.line{border-top:1px solid var(--line)}.line .top{display:flex;gap:.75em;align-items:baseline;padding:.55em 0}.body1{flex:1;min-width:0;display:flex;flex-wrap:wrap;gap:.05em .75em;align-items:baseline}.body1>.open{min-width:min(38%,16em)}.meta{display:flex;flex-wrap:wrap;gap:0 .75em;min-width:0}.line time{font-variant-numeric:tabular-nums}
.bars{display:grid;gap:.7em}.bars>div{display:flex;flex-wrap:wrap;gap:.15em .75em}.bars b{margin-left:auto}.bars b{font-variant-numeric:tabular-nums}.bars i{flex:0 0 100%;height:10px}.bars u{display:block;height:100%;min-width:2px;background:var(--main);border-radius:0 4px 4px 0}.bars u.minus{border-radius:4px 0 0 4px;background:var(--alert)}
.bars small{color:var(--dim);font-weight:500;margin-left:.6em;font-size:.875em}.bars .meter{background:color-mix(in srgb,var(--main) 14%,transparent);border-radius:5px;overflow:hidden}.bars .meter u{min-width:0}.bars .details{flex:0 0 100%}.bars .parts{display:flex;gap:2px}.bars .parts u{background:currentColor;border-radius:0}.bars .parts u:last-child{border-radius:0 4px 4px 0}
.rank{margin:0;padding-left:2em}.rank li{padding:.3em 0;border-bottom:1px solid var(--line)}.rank li:last-child{border:0}.rank li::marker{color:var(--dim)}.rank span{display:inline-block;width:calc(100% - 9em)}.rank b{display:inline-block;width:9em;text-align:right;font-variant-numeric:tabular-nums;vertical-align:top}
.saying{margin:0 0 .5em;font-weight:600;font-variant-numeric:tabular-nums}
.rows3{display:grid;grid-template-columns:fit-content(42%) minmax(4em,1fr) auto}.rows3>div{display:grid;grid-column:1/-1;grid-template-columns:subgrid;gap:1em;align-items:center;border-top:1px solid var(--line)}.rows3>p{grid-column:1/-1}.rows3 b{text-align:right;font-variant-numeric:tabular-nums}.rows3 small{display:block;color:var(--dim);font-weight:400;font-size:.8125em}
.keys{display:flex;flex-wrap:wrap;gap:.25em 1em;font-size:.875em;color:var(--dim);margin:0 0 .5em}.keys span{display:inline-flex;align-items:center;gap:.4em}.keys i,.bars .keys i{flex:none;width:.8em;height:.8em;border-radius:3px;background:currentColor}
.view{container-type:inline-size}.scroll{overflow-x:auto;overscroll-behavior-x:contain}.more1{mask-image:linear-gradient(90deg,#000 calc(100% - 2.5em),#0003)}.free1.less1{mask-image:linear-gradient(90deg,#0003,#000 2.5em)}.free1.more1.less1{mask-image:linear-gradient(90deg,#0003,#000 2.5em calc(100% - 2.5em),#0003)}.short1{white-space:nowrap!important}main{line-break:strict}h2,h3,h4,th,.open,.block b,.steps b{word-break:auto-phrase}.scroll:focus-visible{outline-offset:-3px}.details section{margin-top:.5em}.lines{width:100%}.lines tr+tr{border-top:1px solid var(--line)}.details .lines{font-size:.9375em}.whole1 td,.whole1 th{border:0!important}.whole1 th{text-align:right;font-weight:500;padding-right:1.5em}.whole1 b{font-size:1.15em;color:var(--ink)}.records article+article{margin-top:1.25em;padding-top:1.25em;border-top:1px solid var(--line)}.entry .long{margin:0 0 .6em}.entry .long img{max-height:18em;border-radius:8px;display:inline-block;margin:0 .5em .25em 0}
.bar{position:absolute;min-height:0;min-width:4px;padding:0 .4em;border-radius:5px;border-left:3px solid currentColor;background:color-mix(in srgb,currentColor 20%,var(--card));font-size:.8125em;font-weight:500;line-height:1.5;text-align:left}.bar span,.bar small{color:var(--ink)}.bar[aria-pressed=true]{outline:2px solid currentColor;outline-offset:-1px;z-index:1}.bar.part{background:linear-gradient(90deg,color-mix(in srgb,currentColor 45%,var(--card)) var(--done),color-mix(in srgb,currentColor 18%,var(--card)) 0)}.bar.part small{margin-left:.6em;font-size:.875em;opacity:.75}
.c0{color:var(--main)}.c1{color:light-dark(#f47230,#e76624)}.c2{color:light-dark(#00b894,#00a888)}.c3{color:light-dark(#f2a600,#d28e05)}.c4{color:light-dark(#ee7fac,#e24d8b)}.c5{color:light-dark(#008a17,#0aac23)}.c6{color:light-dark(#6a4ce2,#9887ef)}.c7{color:light-dark(#8a92a0,#767f8d)}.chart{min-height:170px;font-size:.8125em}.text>:first-child{margin-top:0}.text>:last-child{margin-bottom:0}.text{white-space:normal}svg{display:block;overflow:visible;touch-action:pan-y;border-radius:4px}svg text{fill:var(--dim);font-size:1em;font-variant-numeric:tabular-nums}.grid{stroke:var(--line)}.zero{stroke:color-mix(in srgb,var(--ink) 40%,transparent)}.mark{stroke:var(--dim)}path.stroke{fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.wash{fill:currentColor;opacity:.1}.dot{fill:currentColor;stroke:var(--card);stroke-width:2}.columns{fill:currentColor}.columns path{fill:currentColor}.columns.off{opacity:.4}
details{margin-top:.5em}summary{cursor:pointer;color:var(--dim);font-size:.875em;padding:.5em 0}
@container(max-width:34em){.meta{flex:0 0 100%}table:not(.plain),table:not(.plain) tbody{display:block}table:not(.plain) thead{display:none}table:not(.plain) tr:not(.under){display:flex;flex-wrap:wrap;align-items:baseline;gap:.05em 1em;padding:.7em 0 0}table:not(.plain) tr:not(.under)::before{content:"";flex:0 0 100%;order:2}table:not(.plain) tr:not(.under) td{display:block;padding:0;border:0;text-align:left;white-space:normal;order:3;font-size:.9375em}table:not(.plain) td:first-child{flex:1 1 0;min-width:55%;order:0!important;font-size:1em!important}table:not(.plain) td.state{order:1!important}table:not(.plain) td[data-l]:is(:not(.state),.n)::before{content:attr(data-l) " ";color:var(--dim);font-size:.875em}table:not(.plain) td.none{display:none!important}table:not(.plain) td.state.n{text-align:right;margin-left:auto}table:not(.plain) td.state.n{font-weight:600}table:not(.plain) td.state.n::before{font-weight:400}.lines:not(.plain) td:first-child{min-width:38%}.whole1 th{flex:1;padding:0}table:not(.plain) tr.under{display:block}table:not(.plain) td.below{display:block;border-bottom:1px solid var(--line);padding:.7em 0 0}}
`);
