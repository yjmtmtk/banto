/*
 * Draws the displays of the plugin `view` in a card. What to show stands in #view, made by src/plugins/view/draw.ts.
 * Data only ever goes in as text, but for Markdown, which the workspace has made harmless HTML of.
 */
(() => {
  const main = document.querySelector("main");
  const { zone, today, views } = JSON.parse(document.querySelector("#view").textContent);
  const lang = banto.lang || "en";
  const t = /^ja\b/i.test(lang)
    ? { yes: "はい", no: "いいえ", count: "件数", none: "表示するものがありません", noHit: "見つかりません", search: "探す", more: "もっと見る", rest: "ほかにもあります", restSearch: "ほかにもあります。言葉で探せます", empty: "なし", unknown: "（不明）", table: "数字で見る", before: "前へ", after: "次へ", today: "今日", total: "合計", other: "そのほか", spans: { day: "1日", week: "1週間", month: "5週間", quarter: "3か月", year: "1年" }, span: "期間", close: "閉じる", to: "〜", loading: "読み込んでいます", file: "ファイルを開く", createdAt: "作成", updatedAt: "更新", createdBy: "作成した人", updatedBy: "更新した人" }
    : { yes: "Yes", no: "No", count: "Count", none: "Nothing to show", noHit: "Nothing found", search: "Search", more: "Show more", rest: "There is more", restSearch: "There is more. Search to find it", empty: "None", unknown: "(unknown)", table: "Show the numbers", before: "Back", after: "On", today: "Today", total: "Total", other: "Other", spans: { day: "Day", week: "Week", month: "5 weeks", quarter: "3 months", year: "Year" }, span: "Span", close: "Close", to: " – ", loading: "Loading", file: "Open the file", createdAt: "Created", updatedAt: "Updated", createdBy: "Created by", updatedBy: "Updated by" };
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
  /** The color of a value goes by its place among the options, so it is the same in every display. */
  const tone = (f, v) => { const i = f ? (f.options ?? []).indexOf(v) : 0; return i < 0 || i > 6 ? "c7" : `c${i}`; };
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
      })), ...own.map((w, i) => h("section", {}, h("h4", {}, w.label), !theirs[i].length ? h("p.dim", {}, t.empty) : h("div.scroll", {}, h("table.plain", {},
        h("thead", {}, h("tr", {}, w.fields.map((f) => h(`th${isNumber(theirs[i], f) ? ".n" : ""}`, { scope: "col" }, labelOf(f))))),
        h("tbody", {}, theirs[i].map((r) => h("tr", {}, w.fields.map((f) => { const said = text(f, r[f.name]); return h(`td${typeof r[f.name] === "number" && !f.labels ? ".n" : said.length > 16 ? ".long" : ""}`, {}, said); })))))), theirs[i].length === 100 && h("p.dim", {}, t.rest))));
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

  const feed = (view) => listing(view, (rows) => h("div.days", {}, [...byDay(view, rows)].map(([d, those]) => h("section", {}, h("h4", {}, d ? day(d) : t.empty), those.map((r) => {
    const box = h("div.line.entry", {});
    const [short, long] = [view.fields.slice(1).filter((f) => !["markdown", "file"].includes(f.type)), view.fields.slice(1).filter((f) => ["markdown", "file"].includes(f.type))];
    box.prepend(h("div.top", {}, clock(view, r) && h("time", {}, clock(view, r)), opener(view, r.id, titleOf(view, r), box), short.map((f) => { const said = text(f, r[f.name]); return said && h("span.dim", {}, marked(view, f, r[f.name])); })), ...long.map((f) => { const said = full(f, r[f.name]); return said ? h("div.long", {}, said) : ""; }));
    return pressed(box);
  })))));

  /** How much of its goal a record has reached, from 0 to 1 and beyond. Without a goal nobody can say. */
  const shareOf = (view, r) => { const goal = typeof view.goal === "number" ? view.goal : r[view.goal]; return typeof goal === "number" && goal > 0 ? (r[view.value] ?? 0) / goal : null; };
  const percent = (share) => `${Math.floor(share * 100 + 1e-9)}%`;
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

  /* ---- Days and hours ---- */
  const HOUR = 3_600_000;
  const DAYS = 24 * HOUR;
  const byDay = (view, rows) => rows.reduce((m, r) => { const v = r[view.by]; const d = typeof v === "string" && (DAY.test(v) || MOMENT.test(v)) ? dayOf(v) : ""; if (!m.has(d)) m.set(d, []); m.get(d).push(r); return m; }, new Map());
  const clock = (view, r) => (view.timed && MOMENT.test(r[view.by] ?? "") ? dated(new Date(r[view.by]), { hour: "2-digit", minute: "2-digit" }, zone) : "");
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "medium" });
  /** A day or a moment as the clocks here show it, as a number to reckon with. */
  const wall = (v) => (typeof v !== "string" ? NaN : DAY.test(v) ? Date.parse(`${v}T00:00Z`) : MOMENT.test(v) ? Date.parse(`${local.format(new Date(v)).replace(" ", "T")}Z`) : NaN);
  const iso = (at) => new Date(at).toISOString().slice(0, 10);
  /** How far one press goes in each span. */
  const STEP = { day: ["d", 1], week: ["d", 7], month: ["d", 28], quarter: ["m", 1], year: ["m", 3], calendar: ["m", 1] };
  const shifted = (v, [unit, by], times) => { const at = new Date(`${v}T00:00Z`); unit === "m" ? at.setUTCMonth(at.getUTCMonth() + by * times) : at.setUTCDate(at.getUTCDate() + by * times); return iso(at); };
  const FULL = 200;
  /** Something that has to follow its width, such as a week that shows one day on a phone. */
  const fitting = (el, again) => { let width = 0; new ResizeObserver(([{ contentRect }]) => { if (Math.abs(contentRect.width - width) < 1) return; const first = !width; width = contentRect.width; if (!first) requestAnimationFrame(again); }).observe(el); };
  /** A finger drawn to the side turns the page, where nothing under it moves sideways. */
  function swiped(el, turn) {
    let from = null;
    el.addEventListener("touchstart", (e) => { const inner = e.target.closest(".scroll"); from = e.touches.length === 1 && !(inner && inner.scrollWidth > inner.clientWidth + 1) && !e.target.closest(".sheet") ? e.touches[0] : null; }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (!from) return;
      const [x, y] = [e.changedTouches[0].clientX - from.clientX, e.changedTouches[0].clientY - from.clientY];
      if (Math.abs(x) > 50 && Math.abs(x) > 2 * Math.abs(y)) turn(x < 0 ? 1 : -1);
    }, { passive: true });
  }
  /** What is in a window of time that a person can move. Where more is in it than one question gives, it is asked for in halves. */
  function turning(view, body, draw, turn) {
    let span = view.span, turned = 0, asked = 0, rows = [], some = false, late;
    // What was seen before is there at once when somebody comes back to it, and is read again behind it.
    const kept = new Map();
    const place = () => `${span} ${turned}`;
    const window = () => view.spans[span].map((d) => shifted(d, STEP[span], turned));
    const head = h("h3", { "aria-live": "polite" });
    const note = h("p.dim", { role: "status" });
    const holder = h("div.holder", {}, body);
    const back = h("button", { type: "button", hidden: true, onclick: () => { turned = 0; go(); } }, t.today);
    const choice = Object.keys(view.spans).length > 1 && h("select", { "aria-label": t.span, onchange: (e) => { span = e.target.value; turned = 0; go(); } }, Object.keys(view.spans).map((name) => h("option", { value: name, selected: name === span }, t.spans[name])));
    const name = () => {
      const [from, to] = window();
      const last = iso(Date.parse(to) - DAYS);
      const short = (v) => dated(new Date(`${v}T00:00Z`), { ...(from.startsWith(thisYear) ? {} : { year: "numeric" }), month: lang.startsWith("ja") ? "numeric" : "short", day: "numeric" }, "UTC");
      head.textContent = span === "calendar" ? month(from.slice(0, 7), { year: "numeric", month: "long" }) : span === "day" ? day(from) : ["quarter", "year"].includes(span) ? `${month(from.slice(0, 7))}${t.to}${month(last.slice(0, 7))}` : `${short(from)}${t.to}${short(last)}`;
      back.hidden = !turned;
    };
    const paint = (fresh) => {
      clearTimeout(late);
      holder.classList.remove("wait");
      name();
      note.textContent = draw(rows, window(), span, fresh) ? (some ? t.rest : "") : t.none;
    };
    const sorted = (list) => { const at = new Map(list.map((r) => [r, wall(r[view.by])])); return [...list].sort((a, b) => at.get(a) - at.get(b)); };
    const read = async (from, to, deep = 0) => {
      const got = await banto.load(view.key, { from, to });
      const middle = iso((Date.parse(from) + Date.parse(to)) / 2);
      if (got.length < FULL) return got;
      if (deep === 4 || middle === from) { some = true; return got; }
      return (await Promise.all([read(from, middle, deep + 1), read(middle, to, deep + 1)])).flat();
    };
    const keep = () => { if (kept.size > 20) kept.clear(); kept.set(place(), { rows, some }); };
    const load = async (fresh) => {
      const mine = ++asked;
      try {
        some = false;
        const got = [...new Map((await read(...window())).map((r) => [r.id, r])).values()];
        if (mine !== asked) return;
        rows = sorted(got);
        keep();
        paint(fresh);
      } catch (e) { if (mine === asked) { rows = []; paint(true); note.textContent = e.message; } }
    };
    const go = () => {
      clearTimeout(late);
      const known = kept.get(place());
      if (known) { ({ rows, some } = known); paint(true); return void load(false); }
      name();
      // Most answers come before anybody could read an empty page, so what was there stays for that moment.
      holder.classList.add("wait");
      late = setTimeout(() => { rows = []; paint(true); note.textContent = t.loading; }, 400);
      load(true);
    };
    const step = (by) => { turned += by; go(); };
    const arrow = (by, label, sign) => h("button", { type: "button", "aria-label": label, onclick: () => step(by) }, sign);
    let begun = false;
    const part = {
      el: h("div", {}, h("div.turn", {}, head, back, choice, h("span.pair", {}, arrow(-1, t.before, "‹"), arrow(1, t.after, "›"))), holder, note),
      show(data, more) {
        const fresh = !begun;
        begun = true;
        kept.clear();
        if (turned || span !== view.span || more) { if (fresh) { rows = sorted(data); paint(true); } return void load(fresh); }
        asked++; some = false; rows = sorted(data);
        keep();
        paint(fresh);
      },
      again: () => begun && !holder.classList.contains("wait") && paint(false),
      step,
    };
    fitting(holder, part.again);
    swiped(holder, turn ?? step);
    return part;
  }

  /** A row of buttons with the days of a week or a month. */
  const weekdays = (form) => Array.from({ length: 7 }, (_, i) => h("span.dim", {}, dated(new Date(Date.UTC(2024, 0, 7 + i)), { weekday: form }, "UTC")));
  const SLOTS = 3;
  function calendar(view) {
    let chosen = null;
    const grid = h("div.month", {});
    const list = h("div.days", {});
    const part = turning(view, [h("div", {}, legendOf(view)), grid, list], (rows, [from, to], _, fresh) => {
      const [a, b] = [Date.parse(from), Date.parse(to)];
      const items = placed(view, rows, a, b);
      const first = a - new Date(a).getUTCDay() * DAYS;
      const [cells, on] = [[], (i, d) => i.start < d + DAYS && i.end > d];
      // Where the days only have dots, today is open. Otherwise a whole month would stand below them.
      if (fresh) chosen = grid.clientWidth < 560 && today >= from && today < to && items.some((i) => on(i, Date.parse(today))) ? today : null;
      for (let week = first; week < b; week += 7 * DAYS) {
        // Within a week each has a line of its own, so that what takes several days goes through in one.
        const here = items.filter((i) => i.start < week + 7 * DAYS && i.end > week).map((i) => ({ ...i, start: Math.max(week, Math.floor(i.start / DAYS) * DAYS), end: Math.ceil(i.end / DAYS) * DAYS, from: i.start }));
        here.sort((p, q) => p.start - q.start || q.end - q.start - (p.end - p.start) || p.from - q.from);
        apart(here);
        for (let d = week; d < week + 7 * DAYS; d += DAYS) {
          if (d >= b) { cells.push(h("span.over", {})); continue; }
          if (d < a) { cells.push(h("span", {})); continue; }
          const those = here.filter((i) => on(i, d));
          const id = iso(d);
          const [seen, more] = [those.filter((i) => i.at < SLOTS), those.filter((i) => i.at >= SLOTS).length];
          cells.push(h(`button.day${id === today ? ".today" : ""}${those.length ? ".full" : ""}`, { type: "button", "aria-pressed": String(id === chosen), "aria-label": `${day(id)} ${those.length}`, onclick: () => { chosen = chosen === id ? null : id; part.again(); } },
            h("b", {}, String(new Date(d).getUTCDate())), h("span.dots", {}, those.slice(0, 3).map((i) => h(`i.${hue(view, i.r)}`, {}))),
            h("span.names", {}, Array.from({ length: SLOTS }, (_, n) => {
              const i = seen.find((one) => one.at === n);
              if (!i) return seen.some((one) => one.at > n) && h("span.gap", {}, "\u00a0");
              const goes = [i.start < d || (i.from < week && d === week), i.end > d + DAYS];
              return h(`span.name.${hue(view, i.r)}${goes[0] ? ".since" : ""}${goes[1] ? ".on" : ""}`, {}, h("span", {}, i.start < d ? "\u00a0" : `${view.timed && i.from >= week ? `${time(i.from)} ` : ""}${titleOf(view, i.r)}`));
            }), more > 0 && h("span.dim", {}, `+${more}`))));
        }
      }
      grid.replaceChildren(...weekdays("narrow"), ...cells);
      const days = new Map();
      for (const i of items) {
        const id = chosen ?? iso(Math.max(a, i.start));
        if (chosen && !on(i, Date.parse(chosen))) continue;
        days.set(id, [...(days.get(id) ?? []), i.r]);
      }
      list.classList.toggle("whole", !chosen);
      list.replaceChildren(...[...days].sort(([p], [q]) => (p < q ? -1 : 1)).map(([d, those]) => h("section", {}, h("h4", {}, day(d)), those.map((r) => {
        const box = h("div.line", {});
        const rest = view.fields.slice(1).filter((f) => text(f, r[f.name])).map((f) => h("span.dim", {}, marked(view, f, r[f.name])));
        box.prepend(h("div.top", {}, clock(view, r) && h("time", {}, clock(view, r)), view.color && !view.fields.some((f) => f.name === view.color.name) && h(`i.spot.${hue(view, r)}`, {}), opener(view, r.id, titleOf(view, r), box), rest));
        return pressed(box);
      }))));
      return chosen ? days.size : items.length;
    });
    return part;
  }

  /** Where each record begins and ends within the window. Without an end it goes on. */
  const placed = (view, rows, a, b) => rows.flatMap((r) => {
    const start = wall(r[view.by]);
    let end = view.to ? wall(r[view.to]) + (view.whole ? DAYS : 0) : NaN;
    const open = Number.isNaN(end) && view.show === "gantt";
    if (open) end = Infinity;
    else if (!(end > start)) end = start + (view.timed ? HOUR / 2 : DAYS);
    return start < b && end > a ? [{ r, start, end, open }] : [];
  });
  /** Puts what overlaps beside each other: the place of each, and how many there are. */
  function apart(items) {
    const ends = [];
    for (const item of items) {
      const free = ends.findIndex((end) => end <= item.start);
      item.at = free < 0 ? ends.length : free;
      ends[item.at] = item.end;
    }
    return Math.max(1, ends.length);
  }
  /** The hours of a day in which something is, and no fewer than a few. */
  function hours(items, days) {
    let [low, high] = [24, 0];
    for (const { start, end } of items) for (const d of days) if (start < d + DAYS && end > d) { low = Math.min(low, Math.floor((Math.max(start, d) - d) / HOUR)); high = Math.max(high, Math.ceil((Math.min(end, d + DAYS) - d) / HOUR)); }
    if (low >= high) return [9, 17];
    high = Math.min(24, Math.max(high, low + 6));
    return [Math.min(low, high - 6), high];
  }
  /** One record out of a picture: it opens at the place where it was pressed. */
  function picker(view) {
    const el = h("div.sheet", { role: "dialog", hidden: true });
    let id = null;
    const bars = () => [...(el.parentElement?.querySelectorAll(".bar") ?? [])];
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
    document.addEventListener("click", (e) => { if (id && e.target.isConnected && !el.contains(e.target) && !e.target.closest(".bar")) close(); });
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
  const hue = (view, r) => tone(view.color, r[view.color?.name]);
  const legend = (view, items) => { const used = new Set(items.map(({ r }) => r[view.color?.name])); return view.color ? [h("p.keys", {}, view.color.options.filter((o) => used.has(o)).map((o) => h("span", {}, h(`i.${tone(view.color, o)}`, {}), text(view.color, o))))] : []; };
  const legendOf = (view) => (view.color ? legend(view, view.color.options.map((o) => ({ r: { [view.color.name]: o } }))) : []);
  const time = (at) => dated(new Date(at), { hour: "numeric", minute: "2-digit" }, "UTC");
  const place = (v) => v && (typeof v === "object" ? v.id : String(v));

  function gantt(view) {
    const [frame, keys, pick] = [h("div.scroll.gantt", { tabIndex: 0 }), h("div", {}), picker(view)];
    let known = null;
    const part = turning(view, [keys, frame, pick.el], (rows, [from, to], span, fresh) => {
      if (fresh) pick.clear();
      let [a, b] = [Date.parse(from), Date.parse(to)];
      let items = placed(view, rows, a, b);
      if (span === "day") { const [low, high] = hours(items, [a]); [a, b] = [a + low * HOUR, a + high * HOUR]; }
      const x = (v) => (100 * (Math.min(b, Math.max(a, v)) - a)) / (b - a);
      const ticks = [];
      for (let at = a; at < b;) {
        const d = new Date(at);
        const free = [0, 6].includes(d.getUTCDay());
        const word = (form) => dated(d, form, "UTC");
        ticks.push({ at, free: free && ["week", "month"].includes(span), label: { day: () => [String(d.getUTCHours())], week: () => [word({ day: "numeric", weekday: "short" })], month: () => [d.getUTCDate() === 1 ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : String(d.getUTCDate()), h("small", {}, word({ weekday: "narrow" }))], quarter: () => [word({ month: "numeric", day: "numeric" })], year: () => [word({ month: "short" })] }[span]() });
        at = span === "year" ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : at + { day: HOUR, week: DAYS, month: DAYS, quarter: 7 * DAYS }[span];
      }
      const lanes = new Map();
      const { lane } = view;
      if (lane) {
        for (const l of known ?? (lane.options ?? []).map((o) => ({ id: o, name: text(lane, o) }))) lanes.set(l.id, { name: l.name, items: [] });
        for (const item of items) for (const v of [item.r[lane.name] ?? null].flat()) {
          const id = place(v);
          if (!lanes.has(id)) lanes.set(id, { name: id ? text(lane, v) || t.unknown : t.empty, items: [] });
          lanes.get(id).items.push(item);
        }
        if (lanes.has(null)) { const none = lanes.get(null); lanes.delete(null); lanes.set(null, none); }
      } else for (const item of items) lanes.set(item.r.id, { name: titleOf(view, item.r), items: [item] });
      const now = wall(new Date().toISOString());
      const bar = (item) => {
        const { r } = item;
        const share = view.value ? shareOf(view, r) : null;
        const said = lane ? titleOf(view, r) : view.fields.slice(1).map((f) => text(f, r[f.name])).filter(Boolean).join("  ");
        const when = view.timed ? `${time(item.start)}${item.open ? "" : `–${time(item.end)}`}` : `${day(iso(item.start))}${item.open ? "" : ` – ${day(iso(item.end - (view.whole ? DAYS : 0)))}`}`;
        const width = x(item.end) - x(item.start);
        // A name that is longer than its bar goes on beside it, as far as nothing else is there.
        const room = item.open || item.end >= b ? 100 : (100 * (x(item.next) - x(item.start))) / width;
        const name = `${titleOf(view, r)} ${when}${share === null ? "" : ` ${percent(share)}`}`;
        return h(`button.bar.${hue(view, r)}${item.open || item.end > b ? ".on" : ""}${item.start < a ? ".since" : ""}${share === null ? "" : ".part"}`, { type: "button", "data-id": r.id, "aria-pressed": "false", title: name, "aria-label": name, style: `left:${x(item.start)}%;width:${width}%;top:${item.at * 2 + 0.25}em${share === null ? "" : `;--done:${100 * Math.min(1, Math.max(0, share))}%`}`, onclick: (e) => pick.press(r, e.currentTarget) }, h("span", { style: `max-width:max(100%,${room}% - .9em)` }, said, share !== null && h("small", {}, percent(share))));
      };
      const at = frame.scrollLeft;
      keys.replaceChildren(...legend(view, items));
      const longest = Math.max(...[...lanes.values()].map((l) => [...l.name].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 0.9 : 0.55), 0)), 0) + 0.6;
      const names = Math.min(frame.clientWidth && frame.clientWidth < 560 ? 7 : 13, Math.max(3, longest));
      frame.replaceChildren(h("div.lanes", { style: `--name:${names.toFixed(2)};--wide:${{ day: 3.4, week: 6, month: 2.2, quarter: 4.6, year: 5 }[span] * ticks.length}em` },
        h("div.behind", {}, ticks.map(({ at, free }) => h(`i${free ? ".free" : ""}`, { style: `left:${x(at)}%;width:${free ? x(at + DAYS) - x(at) : 0}%` })), now > a && now < b && h("i.now", { style: `left:${x(now)}%` })),
        h("div.name", {}), h("div.ticks", {}, ticks.map(({ at, label }) => h(`span${iso(at) === today && ["week", "month"].includes(span) ? ".today" : ""}`, { style: `left:${x(at)}%` }, label))),
        [...lanes.values()].map((l) => { const deep = apart(l.items); l.items.forEach((item, i) => { item.next = Math.min(b, l.items.slice(i + 1).find((o) => o.at === item.at)?.start ?? b); }); return [h("div.name", {}, l.name), h("div.track", { style: `height:${deep * 2 + 0.25}em` }, l.items.map(bar))]; })));
      pick.mark();
      if (view.after) arrows(frame.firstChild, items);
      // What is now stands in sight, with a little of what was before.
      const wide = frame.firstChild.lastChild.offsetWidth;
      frame.scrollLeft = fresh ? (now > a && now < b ? Math.max(0, (x(now) / 100) * wide - 48) : 0) : at;
      return lanes.size;
    });
    /** From the end of what has to be done before to the beginning of what waits for it. */
    const arrows = (lanes, items) => {
      const bars = new Map([...lanes.querySelectorAll(".bar")].map((el) => { const track = el.offsetParent; return [el.dataset.id, { left: track.offsetLeft + el.offsetLeft, right: track.offsetLeft + el.offsetLeft + el.offsetWidth, y: track.offsetTop + el.offsetTop + el.offsetHeight / 2, half: el.offsetHeight / 2 }]; }));
      const lines = s("svg", { class: "after", width: lanes.offsetWidth, height: lanes.offsetHeight, "aria-hidden": "true" });
      for (const { r } of items) for (const before of [r[view.after] ?? []].flat().map(place)) {
        const [p, q] = [bars.get(before), bars.get(r.id)];
        if (!p || !q) continue;
        const gap = q.y > p.y ? q.y - q.half - 3 : q.y + q.half + 3;
        const way = q.left - p.right >= 14 ? `H${q.left - 8}V${q.y}` : `h5V${gap}H${q.left - 8}V${q.y}`;
        lines.append(s("path", { d: `M${p.right} ${p.y}${way}H${q.left - 1}m-4 -3.5l4 3.5l-4 3.5` }));
      }
      lanes.append(lines);
    };
    return { ...part, show(rows, more, data) { known = view.lanes && !data.more.includes(view.lanes) ? data[view.lanes].map((r) => { const { id, ...rest } = r; return { id, name: String(Object.values(rest)[0] ?? "") || t.unknown }; }) : null; part.show(rows, more); } };
  }

  /** Seven days beside each other, or where there is no room for them one, with the others above it. */
  function week(view) {
    const [strip, frame, keys, pick] = [h("div.month.strip", {}), h("div.scroll", { tabIndex: 0 }), h("div", {}), picker(view)];
    let chosen = null, window = [0, 0];
    const narrow = () => frame.clientWidth > 0 && frame.clientWidth < 35 * parseFloat(getComputedStyle(frame).fontSize);
    const pickDay = (d) => { chosen = d; pick.clear(); part.again(); };
    const part = turning(view, [keys, strip, frame, pick.el], (rows, [from, to], _, fresh) => {
      if (fresh) pick.clear();
      const [a, b] = (window = [Date.parse(from), Date.parse(to)]);
      const items = placed(view, rows, a, b);
      const days = Array.from({ length: 7 }, (_, i) => a + i * DAYS);
      const on = (d) => items.filter((i) => i.start < d + DAYS && i.end > d);
      const [low, high] = hours(items, days);
      const y = (v) => ((v - low * HOUR) / HOUR) * 3;
      const now = wall(new Date().toISOString());
      const at = frame.scrollLeft;
      const one = narrow();
      if (!days.includes(chosen)) chosen = days.find((d) => iso(d) === today) ?? days.find((d) => on(d).length) ?? a;
      const wide = new Map();
      const columns = (one ? [chosen] : days).map((d) => {
        const here = on(d).map((i) => ({ ...i, start: Math.max(i.start, d) - d, end: Math.min(i.end, d + DAYS) - d }));
        // Only what is in each other's way shares the width, and whatever has room to its right takes it.
        const groups = here.reduce((all, i) => { const last = all.at(-1); if (last && i.start < last.end) { last.items.push(i); last.end = Math.max(last.end, i.end); } else all.push({ items: [i], end: i.end }); return all; }, []);
        const bars = groups.flatMap(({ items }) => {
          const n = apart(items);
          wide.set(d, Math.max(wide.get(d) ?? 1, n));
          return items.map((i) => {
            const until = Math.min(n, ...items.filter((o) => o.at > i.at && o.start < i.end && o.end > i.start).map((o) => o.at));
            return h(`button.bar.${hue(view, i.r)}`, { type: "button", "data-id": i.r.id, "aria-pressed": "false", title: `${time(i.start)}–${time(i.end)} ${titleOf(view, i.r)}`, style: `top:${y(i.start)}em;height:${Math.max(1.4, y(i.end) - y(i.start))}em;left:${(100 * i.at) / n}%;width:${(100 * (until - i.at)) / n}%`, onclick: (e) => pick.press(i.r, e.currentTarget) },
              h("span", {}, titleOf(view, i.r)), h("small", {}, `${time(i.start)}–${time(i.end)}`), view.fields.slice(1).map((f) => { const said = text(f, i.r[f.name]); return said && h("small", {}, said); }));
          });
        });
        return h("div.col", {}, bars, now >= d && now < d + DAYS && now - d >= low * HOUR && now - d < high * HOUR && h("i.now", { style: `top:${y(now - d)}em` }));
      });
      keys.replaceChildren(...legend(view, items));
      strip.hidden = !one;
      strip.replaceChildren(...(one ? days.map((d) => h(`button.day${iso(d) === today ? ".today" : ""}${on(d).length ? ".full" : ""}`, { type: "button", "aria-pressed": String(d === chosen), "aria-label": `${day(iso(d))} ${on(d).length}`, onclick: () => pickDay(d) },
        h("span.dim", {}, dated(new Date(d), { weekday: "narrow" }, "UTC")), h("b", {}, String(new Date(d).getUTCDate())), h("span.dots", {}, on(d).slice(0, 3).map((i) => h(`i.${hue(view, i.r)}`, {}))))) : []));
      // A day with much at the same time is wider than the others.
      const share = (d) => Math.min(2.6, 1 + 0.6 * ((wide.get(d) ?? 1) - 1));
      frame.replaceChildren(h("div.week", { style: `--high:${(high - low) * 3}em;grid-template-columns:3em ${one ? "minmax(0,1fr)" : days.map((d) => `minmax(${5 * share(d)}em,${share(d)}fr)`).join(" ")}` },
        !one && [h("div.name", {}), days.map((d) => h(`div.head${iso(d) === today ? ".today" : ""}`, {}, h("span", {}, dated(new Date(d), { day: "numeric", weekday: "short" }, "UTC"))))],
        h("div.name.hours", {}, Array.from({ length: high - low }, (_, i) => h("span", { style: `top:${i * 4}em` }, `${low + i}:00`))), columns));
      pick.mark();
      const i = days.findIndex((d) => iso(d) === today);
      frame.scrollLeft = fresh && !one ? Math.max(0, (columns[Math.max(0, i)].offsetLeft ?? 0) - 60) : at;
      return items.length;
    }, (by) => {
      // On a phone a finger goes from day to day, and over the edge into the next week.
      const next = chosen + by * DAYS;
      if (narrow() && next >= window[0] && next < window[1]) return pickDay(next);
      chosen = narrow() ? next : null;
      part.step(by);
    });
    return part;
  }

  /* ---- Numbers ---- */
  // Of an average of thousands nobody wants the decimals.
  const rounded = (v) => numbers.format(Math.abs(v) >= 1000 ? Math.round(v) : v);
  const measured = (m, v) => (v === null || v === undefined ? "–" : typeof v !== "number" ? text({ type: "" }, v) : `${rounded(v)}${m.unit && (/^[%\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(m.unit) ? "" : " ")}${m.unit}`);
  const measureName = (m) => m.label ?? t.count;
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
  function filled(view, rows) {
    if (!view.turn) return rows;
    const list = rows.filter((r) => ![null, ""].includes(r[view.by.name] ?? null)).reverse();
    const known = new Map(list.map((r) => [r[view.by.name], r]));
    return between([...known.keys()]).map((key) => known.get(key) ?? { [view.by.name]: key, ...Object.fromEntries(view.measures.map((m) => [m.name, m.sums ? 0 : null])) });
  }
  const SERIES = 5;
  /** The second thing to group by becomes what stands beside each other. With many of them the largest are shown, and the rest together where they add up. */
  function pivoted(view, rows) {
    const [m] = view.measures;
    const all = new Map();
    for (const r of rows) { const v = r[view.split.name]; const id = place(v) ?? ""; const one = all.get(id) ?? { id, v, sum: 0 }; one.sum += Math.abs(Number(r[m.name] ?? 0)); all.set(id, one); }
    const few = new Set([...all.values()].sort((a, b) => b.sum - a.sum).slice(0, all.size > SERIES && m.sums ? SERIES - 1 : SERIES).map((s) => s.id));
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
    const frame = h("div.scroll", { tabIndex: 0 });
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
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, m.unit), right.list.map((c) => h("th.n", { scope: "col" }, name(view.across, c, true))), totals && h("th.n", { scope: "col" }, t.total))),
          h("tbody", {}, down.list.map((d) => h("tr", {}, h("th", { scope: "row" }, name(view.by, d)), right.list.map((c) => { const v = cell(d, c); return h("td.n", { style: v > 0 && high ? `--part:${Math.round((32 * v) / high)}%` : null }, v === null || (v === 0 && m.sums) ? "" : typeof v === "number" ? rounded(v) : measured(m, v)); }), totals && h("td.n", {}, h("b", {}, rounded(sum(right.list.map((c) => cell(d, c)))))))),
            m.sums && down.list.length > 1 && h("tr", {}, h("th", { scope: "row" }, t.total), right.list.map((c) => h("td.n", {}, h("b", {}, rounded(sum(down.list.map((d) => cell(d, c))))))), totals && h("td.n", {}, h("b", {}, rounded(sum(down.list.flatMap((d) => right.list.map((c) => cell(d, c))))))))))] : []));
        // Of months and days the latest are the ones to see first.
        frame.scrollLeft = frame.dataset.seen || !view.acrossTime ? at : 1e6;
        frame.dataset.seen = "1";
        note.textContent = !down.list.length ? t.none : more || down.more || right.more ? t.rest : "";
      },
    };
  }

  const groupName = (view, r, brief) => {
    const v = r[view.by.name];
    if (typeof v === "string" && MONTH.test(v)) return month(v);
    if (typeof v === "string" && DAY.test(v) && brief) return dated(new Date(`${v}T00:00Z`), { month: "numeric", day: "numeric" }, "UTC");
    return text({ ...view.by, type: view.by.type === "text" ? "" : view.by.type }, v) || t.empty;
  };
  const asTable = (view, rows) => h("details", {}, h("summary", {}, t.table), h("div.scroll", {}, h("table.plain", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, view.by.label ?? ""), view.measures.map((m) => h("th.n", { scope: "col" }, measureName(m))))), h("tbody", {}, [...rows].map((r) => h("tr", {}, h("td", {}, groupName(view, r)), view.measures.map((m) => h("td.n", {}, measured(m, r[m.name])))))))));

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
  function chart(asked) {
    let view = asked;
    const lines = view.show === "line";
    const says = h(`p.says${asked.split ? ".several" : ""}`, { "aria-live": "polite" });
    const area = h("div.chart", {});
    const below = h("div", {});
    const note = h("p.dim", {});
    let rows = [], at = null, width = 0;
    const hueOf = (m, i) => `c${m.name === "rest" ? 7 : i}`;
    const say = () => {
      const r = rows[at ?? rows.length - 1];
      says.replaceChildren(...[r ? [h("span.dim", {}, groupName(view, r)), view.whole && h("span", {}, h("b", {}, measured(view.whole, r.total))), ...view.measures.map((m, i) => h("span", {}, view.measures.length > 1 && h(`i.key.${hueOf(m, i)}`, {}), view.measures.length > 1 && h("span.dim", {}, measureName(m)), h("b", {}, measured(m, r[m.name]))))] : []].flat(2).filter(Boolean));
    };
    const draw = () => {
      if (!width || !rows.length) return area.replaceChildren();
      const size = parseFloat(getComputedStyle(area).fontSize);
      const height = Math.round(Math.min(280, Math.max(170, width * 0.42)));
      const stacked = !lines && view.measures.length > 1;
      const values = rows.flatMap((r) => (stacked ? [1, -1].map((sign) => view.measures.reduce((n, m) => n + Math.max(0, sign * (r[m.name] ?? 0)), 0) * sign) : view.measures.map((m) => r[m.name]))).filter((v) => typeof v === "number");
      const ticks = steps(Math.min(0, ...values), Math.max(0, ...values));
      const said = ticks.map((v) => (Math.abs(ticks.at(-1)) >= 10_000 ? short : numbers).format(v));
      const wide = (s) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0) * size;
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
      const mark = s("line", { class: "mark", y1: top, y2: bottom, x1: -9, x2: -9 });
      if (lines) svg.append(mark);
      const columns = [];
      const dots = [];
      if (lines) view.measures.forEach((m, k) => {
        // Where nothing is known, the line stops. Moments are only those at which something was measured, of one or of another.
        let path = "", down = false;
        rows.forEach((r, i) => { const v = r[m.name]; if (typeof v !== "number") return void (down &&= !!view.moments); path += `${down ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; down = true; });
        if (view.measures.length === 1 && values.length === rows.length && rows.length > 1) svg.append(s("path", { class: `wash ${hueOf(m, k)}`, d: `${path}L${x(rows.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z` }));
        svg.append(s("path", { class: `stroke ${hueOf(m, k)}`, d: path, pathLength: 1 }));
        dots.push(s("circle", { class: `dot ${hueOf(m, k)}`, r: 5, cx: -9, cy: -9 }));
        svg.append(dots[k]);
      });
      else rows.forEach((r, i) => {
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
      const point = () => {
        const i = at ?? rows.length - 1;
        if (lines) {
          view.measures.forEach((m, k) => { const v = rows[i][m.name]; dots[k].setAttribute("cx", typeof v === "number" ? x(i) : -9); dots[k].setAttribute("cy", typeof v === "number" ? y(v) : -9); });
          for (const end of ["x1", "x2"]) mark.setAttribute(end, at === null ? -9 : x(i));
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
        if (by) { e.preventDefault(); at = Math.min(rows.length - 1, Math.max(0, (at ?? rows.length - 1) + by)); point(); }
      });
      area.replaceChildren(svg);
      point();
    };
    new ResizeObserver(([{ contentRect }]) => { if (Math.floor(contentRect.width) !== width) { width = Math.floor(contentRect.width); requestAnimationFrame(draw); } }).observe(area);
    return {
      el: h("div", {}, says, area, below, note),
      show(data) {
        const open = below.querySelector("details")?.open;
        const cut = asked.split && pivoted(asked, data);
        if (cut) view = cut.view;
        rows = filled(view, cut ? cut.rows : data);
        area.hidden = !rows.length;
        at = null;
        say();
        draw();
        below.replaceChildren(...(rows.length ? [asTable(view, rows)] : []));
        if (open) below.firstChild.open = true;
        // Without one, a name to tell what the number is.
        note.textContent = !rows.length ? t.none : cut?.partly ? t.rest : "";
      },
    };
  }

  const KINDS = { table, cards, record, feed, board, calendar, week, gantt, numbers: figures, bars, line: chart, matrix, progress };
  main.append(h("style", {}, `
.view+.view{margin-top:1.5em}h2,h3,h4{margin:0;line-height:1.5}h2{font-size:1em;margin-bottom:.5em}h3{font-size:1em}h4{font-size:.875em;color:var(--dim);padding:.75em 0 .1em}p{margin:.5em 0}.dim{font-size:.875em}p:empty{display:none}[hidden]{display:none!important}
input[type=search]{width:100%;margin-bottom:.5em}.open{all:unset;cursor:pointer;font-weight:600;border-radius:4px;overflow-wrap:anywhere}.open:focus-visible{outline:3px solid var(--main);outline-offset:2px}
.open::after{content:"";display:inline-block;width:.4em;height:.4em;margin:0 .2em .2em .5em;border:solid var(--dim);border-width:0 1.5px 1.5px 0;rotate:45deg}.open[aria-expanded=true]::after{rotate:-135deg;margin-bottom:-.05em}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th{font-size:.875em;color:var(--dim);font-weight:500;white-space:nowrap}th button{all:unset;cursor:pointer}th button:focus-visible{outline:3px solid var(--main)}th[aria-sort] button{color:var(--ink);font-weight:650}th[aria-sort=ascending] button::after{content:" ↑"}th[aria-sort=descending] button::after{content:" ↓"}
td,th{padding:.55em 1.25em .55em 0;vertical-align:baseline}td:last-child,th:last-child{padding-right:0}td.below{padding:0;border:0}td.below.has{padding-bottom:.75em;border-bottom:1px solid var(--line)}
.details{margin:.25em 0;padding:.75em .875em;border-radius:10px;background:var(--back)}.details dl{display:grid;grid-template-columns:fit-content(40%) 1fr;gap:.4em 1em;margin:0}.details{container-type:inline-size}@container(max-width:17em){.details dl{grid-template-columns:1fr;gap:0}.details dt:not(:first-child){margin-top:.4em}}.details dt{color:var(--dim);font-size:.875em;line-height:1.85}.details dd{margin:0;white-space:pre-wrap}.details img{display:block;max-height:20em;border-radius:8px}
.blocks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15em),1fr));gap:.75em;align-items:start}.block{border:1px solid var(--line);border-radius:11px;padding:.75em .875em;overflow:hidden}.block>img{display:block;width:calc(100% + 1.75em);max-width:none;margin:-.75em -.875em .75em;aspect-ratio:3/2;object-fit:cover}.block>p{display:flex;gap:.75em;justify-content:space-between;margin:.25em 0 0;font-size:.9375em}.block>p .dim{flex:none}.block>p :last-child{text-align:right}.block .details{margin:.75em -.35em -.1em}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(min(15em,78vw),1fr);gap:.75em;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x proximity}.board section{scroll-snap-align:start;background:var(--back);border-radius:12px;padding:.625em}.board h3{padding:.1em .25em .5em;display:flex;align-items:center;gap:.5em}.board h3 .dim{flex:none}.board h3 i{flex:none;width:.6em;height:.6em;border-radius:50%;background:currentColor}.board .block{background:var(--card);margin-top:.5em}
.turn{display:flex;align-items:center;gap:.5em;margin-bottom:.5em}.turn h3{flex:1}.turn button{min-width:44px;font-size:1.25em;line-height:1}.pair{display:flex;gap:2px}.pair button:first-child{border-radius:11px 4px 4px 11px}.pair button:last-child{border-radius:4px 11px 11px 4px}.holder{position:relative}.holder>*{transition:opacity .15s}.holder.wait>*{opacity:.45}.month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px;text-align:center}
.day{display:flex;flex-direction:column;align-items:center;gap:3px;min-height:44px;padding:.35em .1em;border-radius:9px;background:none;font-weight:400}.day b{font-weight:400;min-width:1.7em;line-height:1.7;border-radius:1em}.day.full b{font-weight:700}.day.today b{background:var(--main);color:var(--on-main)}.day[aria-pressed=true]{background:color-mix(in srgb,var(--ink) 9%,transparent)}.dots{display:flex;gap:3px;height:5px}.dots i{width:5px;height:5px;border-radius:50%;background:currentColor}.strip{margin-bottom:.5em}.strip .day{gap:1px}.strip .dim{font-size:.75em}
.tag{display:inline-flex;align-items:center;gap:.4em;white-space:nowrap}.tag i,.spot{flex:none;width:.6em;height:.6em;border-radius:50%;background:currentColor;align-self:center}
.sheet{position:absolute;z-index:5;width:min(100%,24em);padding:.35em .875em .75em;border-radius:14px;background:var(--card);border:1px solid var(--line);box-shadow:0 1px 2px #0002,0 12px 32px #0003}.sheet .top{display:flex;align-items:center;justify-content:space-between;gap:.5em}.sheet h4{padding:0;font-size:1em;color:var(--ink)}.sheet .top button{background:none;border:0;min-width:44px;margin-right:-.6em;font-size:1.4em;line-height:1;color:var(--dim);font-weight:400}.sheet .details{margin:0;padding:0;background:none}
.than{margin:.1em 0 0;font-size:.875em;color:var(--dim)}.than b{color:var(--ink);font-weight:600;margin-right:.6em}
@media(hover:hover){.press{cursor:pointer}tr.press:hover td{background:color-mix(in srgb,var(--ink) 3.5%,transparent)}.block.press:hover{border-color:color-mix(in srgb,var(--ink) 30%,transparent)}.press:has(.details:hover){cursor:auto}}
@media(prefers-reduced-motion:no-preference){.fresh .bars u{animation:wide .6s cubic-bezier(.2,.7,.2,1) backwards;transform-origin:left}.fresh .columns{animation:high .6s cubic-bezier(.2,.7,.2,1) backwards;transform-box:fill-box;transform-origin:bottom}.fresh .stroke{stroke-dasharray:1;animation:draw .8s ease-out backwards}.fresh .wash{animation:fade .8s ease-in backwards}.sheet{animation:fade .12s}}@keyframes wide{from{transform:scaleX(0)}}@keyframes high{from{transform:scaleY(0)}}@keyframes draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}@keyframes fade{from{opacity:0}}.names{display:none}
.line{border-top:1px solid var(--line)}.line .top{display:flex;flex-wrap:wrap;gap:.1em .75em;align-items:baseline;padding:.55em 0}.line time{font-variant-numeric:tabular-nums}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--least)),1fr));gap:1em 1.25em}.figures div{display:flex;flex-direction:column}.figures strong{white-space:nowrap;font-size:2em;line-height:1.25;letter-spacing:-.02em}.figures small{font-size:.5em;font-weight:500;letter-spacing:0;margin-left:.25em}
.bars{display:grid;gap:.7em}.bars>div{display:flex;flex-wrap:wrap;gap:.15em .75em}.bars b{margin-left:auto}.bars b{font-variant-numeric:tabular-nums}.bars i{flex:0 0 100%;height:10px}.bars u{display:block;height:100%;min-width:2px;background:var(--main);border-radius:0 4px 4px 0}.bars u.minus{border-radius:4px 0 0 4px;background:var(--alert)}
.bars small{color:var(--dim);font-weight:500;margin-left:.6em;font-size:.875em}.bars .meter{background:color-mix(in srgb,var(--main) 14%,transparent);border-radius:5px;overflow:hidden}.bars .meter u{min-width:0}.bars .details{flex:0 0 100%}.bars .parts{display:flex;gap:2px}.bars .parts u{background:currentColor;border-radius:0}.bars .parts u:last-child{border-radius:0 4px 4px 0}
.keys{display:flex;flex-wrap:wrap;gap:.25em 1em;font-size:.875em;color:var(--dim);margin:0 0 .5em}.keys span{display:inline-flex;align-items:center;gap:.4em}.keys i{width:.8em;height:.8em;border-radius:3px;background:currentColor}
.scroll{overflow-x:auto;overscroll-behavior-x:contain}.scroll:focus-visible{outline-offset:-3px}.details section{margin-top:.5em}.details .plain{font-size:.9375em}.details .plain td{white-space:nowrap}.details .plain td.long{white-space:normal;min-width:14em}.records article+article{margin-top:1.25em;padding-top:1.25em;border-top:1px solid var(--line)}.entry .long{margin:0 0 .6em}.entry .long img{max-height:18em;border-radius:8px;display:inline-block;margin:0 .5em .25em 0}
.matrix{border-collapse:separate;border-spacing:0}.matrix td,.matrix th{padding:.45em .6em;white-space:nowrap}.matrix th:first-child{position:sticky;left:0;background:var(--card);z-index:1;padding-left:0;color:var(--ink);max-width:11em;white-space:normal;min-width:6em}.matrix td{background:color-mix(in srgb,var(--main) var(--part,0%),transparent)}
.bar{position:absolute;min-height:0;min-width:4px;padding:0 .4em;border-radius:5px;border-left:3px solid currentColor;background:color-mix(in srgb,currentColor 20%,var(--card));font-size:.8125em;font-weight:500;line-height:1.5;text-align:left}.bar span,.bar small{color:var(--ink)}.bar[aria-pressed=true]{outline:2px solid currentColor;outline-offset:-1px;z-index:1}.bar.part{background:linear-gradient(90deg,color-mix(in srgb,currentColor 45%,var(--card)) var(--done),color-mix(in srgb,currentColor 18%,var(--card)) 0)}.bar.part small{margin-left:.6em;font-size:.875em;opacity:.75}
.lanes{position:relative;display:grid;grid-template-columns:calc(var(--name)*1em) minmax(var(--wide),1fr);min-width:max-content}.lanes .name{position:sticky;left:0;z-index:2;background:var(--card);padding:.3em .5em .3em 0;font-size:.875em;line-height:1.35;border-bottom:1px solid var(--line);overflow-wrap:anywhere;min-width:0}.track{position:relative;border-bottom:1px solid var(--line);font-size:.875em}.track .bar{height:1.95em;font-size:1em;line-height:1.95em;white-space:nowrap}.track .bar span{display:block;width:fit-content;max-width:100%;overflow:hidden;text-overflow:ellipsis;position:sticky;left:calc(var(--name)*1.143em + .4em)}.after{position:absolute;left:0;top:0;pointer-events:none;overflow:hidden}.after path{fill:none;stroke:var(--dim);stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round}.bar.on{border-radius:5px 0 0 5px}.bar.since{border-left:0;border-radius:0 5px 5px 0}.bar.since.on{border-radius:0}
.ticks{position:relative;height:3em;border-bottom:1px solid var(--line);font-size:.8125em;color:var(--dim)}.ticks span{position:absolute;bottom:.2em;padding-left:.3em;line-height:1.3;white-space:nowrap}.ticks small{display:block;font-size:.875em}.ticks .today{color:var(--ink);font-weight:700}.behind{position:absolute;inset:0 0 0 calc(var(--name)*1em)}.behind i{position:absolute;top:0;bottom:0;border-left:1px solid var(--line)}.behind .free{background:color-mix(in srgb,var(--ink) 4%,transparent)}.behind .now{border-left:2px solid var(--alert)}
.week{display:grid;min-width:max-content}.week .name{position:sticky;left:0;z-index:2;background:var(--card)}.week .head{text-align:center;padding:.35em 0;font-size:.875em;color:var(--dim)}.week .today span{background:var(--main);color:var(--on-main);border-radius:1em;padding:.15em .6em;font-weight:600}.hours,.col{position:relative;height:var(--high)}.hours span{position:absolute;font-size:.75em;color:var(--dim);line-height:1;padding-top:.2em}.col{border-left:1px solid var(--line);background:repeating-linear-gradient(var(--line) 0 1px,transparent 1px 3em)}.col .bar{container-type:inline-size;display:flex;flex-direction:column;align-items:stretch;overflow:clip;white-space:nowrap;font-size:1em;line-height:1.3;padding:.15em .35em;border-top:1px solid var(--card);border-right:1px solid var(--card)}.col .bar>*{flex:none;font-size:.8125em;overflow:hidden;text-overflow:ellipsis}.col .bar small{font-size:.75em;opacity:.8}@container(max-width:4.4em){.col .bar span{white-space:normal;overflow-wrap:anywhere}.col .bar small{display:none}}.col .now{pointer-events:none;position:absolute;left:0;right:0;border-top:2px solid var(--alert)}
.turn select{min-height:44px;padding:.25em .5em;font-size:max(16px,.875em)}.turn button:not([aria-label]){font-size:.875em;min-width:0}
.says{display:flex;flex-wrap:wrap;gap:.1em 1em;align-items:baseline;margin:0 0 .25em}.says>span:not(.dim){display:inline-flex;gap:.4em;align-items:baseline}.says b{font-size:1.25em;line-height:1.4}.several{gap:.1em 1.25em;margin-bottom:.6em}.several>.dim{flex:0 0 100%}.several>span:nth-child(2){flex:0 0 100%}.several>span:nth-child(2) b{font-size:1.75em;line-height:1.25;letter-spacing:-.02em}.several>span:nth-child(n+3){font-size:.9375em}.several>span:nth-child(n+3) b{font-size:1em}.key{width:12px;height:3px;border-radius:2px;align-self:center;background:currentColor}
.c0{color:var(--main)}.c1{color:light-dark(#f47230,#e76624)}.c2{color:light-dark(#00b894,#00a888)}.c3{color:light-dark(#f2a600,#d28e05)}.c4{color:light-dark(#ee7fac,#e24d8b)}.c5{color:light-dark(#008a17,#0aac23)}.c6{color:light-dark(#6a4ce2,#9887ef)}.c7{color:light-dark(#8a92a0,#767f8d)}.chart{min-height:170px;font-size:.8125em}.text>:first-child{margin-top:0}.text>:last-child{margin-bottom:0}.text{white-space:normal}svg{display:block;overflow:visible;touch-action:pan-y;border-radius:4px}svg text{fill:var(--dim);font-size:1em;font-variant-numeric:tabular-nums}.grid{stroke:var(--line)}.zero{stroke:color-mix(in srgb,var(--ink) 40%,transparent)}.mark{stroke:var(--dim)}path.stroke{fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.wash{fill:currentColor;opacity:.1}.dot{fill:currentColor;stroke:var(--card);stroke-width:2}.columns{fill:currentColor}.columns path{fill:currentColor}.columns.off{opacity:.4}
details{margin-top:.5em}summary{cursor:pointer;color:var(--dim);font-size:.875em;padding:.5em 0}
@media(min-width:40em){.month:not(.strip){gap:0;border:solid var(--line);border-width:0 1px 1px 0}.month:not(.strip)>.dim{padding:.3em 0;border-bottom:1px solid var(--line);margin-right:-1px;background:var(--card)}.month>.over{border-top:1px solid var(--line);margin-top:-1px}.month:not(.strip) .day{align-items:stretch;min-height:7em;border-radius:0;border:0;border-left:1px solid var(--line);border-top:1px solid var(--line);margin-top:-1px;padding:.3em 0;text-align:left;justify-content:flex-start}.month:not(.strip) .day b{align-self:flex-start;text-align:center;margin-left:.25em}.month:not(.strip) .dots{display:none}.month:not(.strip) .names{display:grid;gap:2px;font-size:.8125em;line-height:1.55}.names>.dim{padding-left:.5em}.names .name{background:color-mix(in srgb,currentColor 20%,var(--card));border-left:3px solid currentColor;border-radius:4px;margin:0 3px;padding:0 .3em;overflow:hidden;white-space:nowrap}.names .name span{color:var(--ink);display:block;overflow:hidden;text-overflow:ellipsis}.names .name.on{margin-right:-1px;border-radius:4px 0 0 4px}.names .name.since{margin-left:-1px;border-left:0;border-radius:0 4px 4px 0}.names .name.since.on{border-radius:0}.days.whole{display:none}}
@media(max-width:34em){table:not(.plain),table:not(.plain) tbody{display:block}table:not(.plain) thead{display:none}table:not(.plain) tr:not(.under){display:flex;flex-wrap:wrap;align-items:baseline;gap:.05em 1em;padding:.7em 0 0}table:not(.plain) tr:not(.under)::before{content:"";flex:0 0 100%;order:2}table:not(.plain) tr:not(.under) td{display:block;padding:0;border:0;text-align:left;white-space:normal;order:3;font-size:.9375em}table:not(.plain) td:first-child{flex:1 1 0;min-width:55%;order:0!important;font-size:1em!important}table:not(.plain) td.state{order:1!important}table:not(.plain) td[data-l]:not(.state)::before{content:attr(data-l) " ";color:var(--dim);font-size:.875em}table:not(.plain) td.none{display:none!important}table:not(.plain) tr.under{display:block}table:not(.plain) td.below{display:block;border-bottom:1px solid var(--line);padding:.7em 0 0}}`));
  const parts = views.map((view) => {
    const part = KINDS[view.show](view);
    const el = h("section.view.fresh", {}, view.title && h("h2", {}, view.title), part.el);
    main.append(el);
    return { view, part, el };
  });
  let begun = false;
  banto.show((data) => {
    // Once a record has gone, so has its place.
    for (const [key, { box }] of opened) if (!box.isConnected) opened.delete(key);
    for (const { view, part } of parts) part.show(data[view.key] ?? [], data.more.includes(view.key), data);
    // Bars and lines grow once. Whatever changes later is simply there.
    if (!begun) setTimeout(() => parts.forEach(({ el }) => el.classList.remove("fresh")), 900);
    begun = true;
    for (const { box, read } of opened.values()) if (box.isConnected) read();
  });
})();
