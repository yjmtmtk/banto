/*
 * Draws the displays of the plugin `view` in a card. What to show stands in #view, made by src/plugins/view/draw.ts.
 * Data only ever goes in as text, but for Markdown, which the workspace has made harmless HTML of.
 */
(() => {
  const main = document.querySelector("main");
  const { zone, today, views } = JSON.parse(document.querySelector("#view").textContent);
  const lang = banto.lang || "en";
  const t = /^ja\b/i.test(lang)
    ? { yes: "はい", no: "いいえ", count: "件数", none: "表示するものがありません", noHit: "見つかりません", search: "探す", more: "もっと見る", rest: "ほかにもあります", restSearch: "ほかにもあります。言葉で探せます", empty: "なし", unknown: "（不明）", table: "数字で見る", before: "前の月", after: "次の月", all: "すべての項目", loading: "読み込んでいます", file: "ファイルを開く", createdAt: "作成", updatedAt: "更新", createdBy: "作成した人", updatedBy: "更新した人" }
    : { yes: "Yes", no: "No", count: "Count", none: "Nothing to show", noHit: "Nothing found", search: "Search", more: "Show more", rest: "There is more", restSearch: "There is more. Search to find it", empty: "None", unknown: "(unknown)", table: "Show the numbers", before: "Month before", after: "Next month", all: "All fields", loading: "Loading", file: "Open the file", createdAt: "Created", updatedAt: "Updated", createdBy: "Created by", updatedBy: "Updated by" };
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

  /* ---- One record, on a tap ---- */
  const opened = new Map();
  /** What is open stays open when the data comes anew, and is read anew too. */
  function details(view, id) {
    const box = h("div.details", {});
    const read = () => banto.load(view.one, { id }).then(([record]) => {
      if (!record) return box.replaceChildren(h("p.dim", {}, t.noHit));
      box.replaceChildren(h("dl", {}, view.all.map((f) => {
        const v = record[f.name];
        const files = f.type === "file" ? [v ?? []].flat() : [];
        const said = text(f, v);
        return (files.length || said) && [h("dt", {}, labelOf(f)), h("dd", {}, files.length ? files.map((file) => picture(file, labelOf(f))) : f.type === "markdown" ? h("div.text", { innerHTML: said }) : said)];
      })));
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
      return [h("tr", {}, view.fields.map((f, i) => {
        const said = text(f, r[f.name]);
        return h(`td${typeof r[f.name] === "number" && !f.labels ? ".n" : ""}${said ? "" : ".none"}`, { "data-l": i ? labelOf(f) : null }, i ? said : opener(view, r.id, said || t.empty, below));
      })), h("tr.under", {}, below)];
    }))));
  const block = (view, r) => {
    const box = h("div.block", {});
    const image = view.image && [r[view.image] ?? []].flat()[0];
    box.append(...[image && picture(image, ""), h("div.top", {}, opener(view, r.id, titleOf(view, r), box)), ...view.fields.slice(1).map((f) => { const said = text(f, r[f.name]); return said && h("p", {}, h("span.dim", {}, labelOf(f)), h("span", {}, said)); })].filter(Boolean));
    // Opened before: it comes last.
    const open = box.querySelector(".details");
    if (open) box.append(open);
    return box;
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
        const columns = [...view.columns.map((c) => ({ label: c.label, rows: rows.filter((r) => r[view.by] === c.value) })), ...(other.length ? [{ label: t.empty, rows: other }] : [])];
        el.replaceChildren(...columns.map((c) => h("section", {}, h("h3", {}, c.label, " ", h("span.dim", {}, more ? "" : String(c.rows.length))), c.rows.map((r) => block(view, r)))));
        el.scrollLeft = at;
        note.textContent = more ? t.rest : "";
      },
    };
  }

  function calendar(view) {
    const first = today.slice(0, 7);
    let now = first, chosen = null, rows = [], asked = 0;
    const shift = (m, by) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + by, 1)).toISOString().slice(0, 7);
    const head = h("h3", { "aria-live": "polite" });
    const grid = h("div.month", {});
    const list = h("div.days", {});
    const note = h("p.dim", { role: "status" });
    const input = () => ({ from: `${now}-01`, to: `${shift(now, 1)}-01` });
    const draw = (more) => {
      head.textContent = month(now, { year: "numeric", month: "long" });
      const start = new Date(`${now}-01T00:00Z`);
      const lead = start.getUTCDay();
      const length = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
      const days = Map.groupBy ? Map.groupBy(rows, (r) => dayOf(r[view.by])) : rows.reduce((m, r) => { const d = dayOf(r[view.by]); return m.set(d, [...(m.get(d) ?? []), r]); }, new Map());
      grid.replaceChildren(
        ...Array.from({ length: 7 }, (_, i) => h("span.dim", {}, dated(new Date(Date.UTC(2024, 0, 7 + i)), { weekday: "narrow" }, "UTC"))),
        ...Array.from({ length: lead }, () => h("span", {})),
        ...Array.from({ length }, (_, i) => {
          const d = `${now}-${String(i + 1).padStart(2, "0")}`;
          const here = days.get(d) ?? [];
          const cell = h(`button.day${d === today ? ".today" : ""}${here.length ? ".full" : ""}`, { type: "button", "aria-pressed": String(d === chosen), "aria-label": `${day(d)} ${here.length}`, onclick: () => { chosen = chosen === d ? null : d; draw(more); } },
            h("b", {}, String(i + 1)), h("span.dots", {}, here.slice(0, 3).map(() => h("i", {}))), h("span.names", {}, here.slice(0, 3).map((r) => h("span", {}, titleOf(view, r))), here.length > 3 && h("span.dim", {}, `+${here.length - 3}`)));
          return cell;
        }));
      const wanted = [...days].filter(([d]) => !chosen || d === chosen);
      const clock = (r) => (view.timed ? dated(new Date(r[view.by]), { hour: "2-digit", minute: "2-digit" }, zone) : "");
      list.replaceChildren(...wanted.map(([d, those]) => h("section", {}, h("h4", {}, day(d)), those.map((r) => {
        const box = h("div.line", {});
        const rest = view.fields.slice(1).map((f) => text(f, r[f.name])).filter(Boolean).join("  ");
        box.prepend(h("div.top", {}, clock(r) && h("time", {}, clock(r)), opener(view, r.id, titleOf(view, r), box), rest && h("span.dim", {}, rest)));
        return box;
      }))));
      note.textContent = !wanted.length ? t.none : more ? t.rest : "";
    };
    const load = async () => {
      const mine = ++asked;
      try {
        const got = await banto.load(view.key, input());
        if (mine === asked) { rows = got; draw(got.length === 200); }
      } catch (e) { if (mine === asked) note.textContent = e.message; }
    };
    const go = (by) => { now = shift(now, by); chosen = null; rows = []; draw(false); note.textContent = t.loading; load(); };
    return {
      el: h("div", {}, h("div.turn", {}, h("button", { type: "button", "aria-label": t.before, onclick: () => go(-1) }, "‹"), head, h("button", { type: "button", "aria-label": t.after, onclick: () => go(1) }, "›")), grid, list, note),
      show(data, more) { if (now !== first) return void load(); rows = data; draw(more); },
    };
  }

  /* ---- Numbers ---- */
  // Of an average of thousands nobody wants the decimals.
  const rounded = (v) => numbers.format(Math.abs(v) >= 1000 ? Math.round(v) : v);
  const measured = (m, v) => (v === null || v === undefined ? "–" : typeof v !== "number" ? text({ type: "" }, v) : `${rounded(v)}${m.unit && (/^[%\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(m.unit) ? "" : " ")}${m.unit}`);
  const measureName = (m) => m.label ?? t.count;
  function figures(view) {
    const el = h("div.figures", {});
    return { el, show(rows) { el.replaceChildren(...view.measures.map((m) => { const v = rows[0]?.[m.name] ?? (m.sums ? 0 : null); return h("div", {}, h("span.dim", {}, measureName(m)), h("strong", {}, typeof v === "string" ? text({ type: "" }, v) : v === null ? "–" : rounded(v), typeof v === "number" && m.unit && h("small", {}, m.unit))); })); } };
  }

  /** Months and days without a record are missing in the answer. A chart over time has to show them. */
  function filled(view, rows) {
    const list = view.turn ? [...rows].reverse() : rows;
    const keys = list.map((r) => r[view.by.name]).filter((v) => typeof v === "string");
    const unit = view.turn && keys.length > 1 ? (keys.every((k) => MONTH.test(k)) ? "month" : keys.every((k) => DAY.test(k)) ? "day" : null) : null;
    if (!unit) return list;
    const known = new Map(list.map((r) => [r[view.by.name], r]));
    const out = [];
    const at = new Date(`${keys[0]}${unit === "month" ? "-01" : ""}T00:00Z`);
    for (let n = 0; n < 800; n++) {
      const key = at.toISOString().slice(0, unit === "month" ? 7 : 10);
      out.push(known.get(key) ?? { [view.by.name]: key, ...Object.fromEntries(view.measures.map((m) => [m.name, m.sums ? 0 : null])) });
      if (key === keys.at(-1)) return out;
      unit === "month" ? at.setUTCMonth(at.getUTCMonth() + 1) : at.setUTCDate(at.getUTCDate() + 1);
    }
    return list;
  }
  const groupName = (view, r, brief) => {
    const v = r[view.by.name];
    if (typeof v === "string" && MONTH.test(v)) return month(v);
    if (typeof v === "string" && DAY.test(v) && brief) return dated(new Date(`${v}T00:00Z`), { month: "numeric", day: "numeric" }, "UTC");
    return text({ ...view.by, type: view.by.type === "text" ? "" : view.by.type }, v) || t.empty;
  };
  const asTable = (view, rows) => h("details", {}, h("summary", {}, t.table), h("table.plain", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, view.by.label ?? ""), view.measures.map((m) => h("th.n", { scope: "col" }, measureName(m))))), h("tbody", {}, [...rows].map((r) => h("tr", {}, h("td", {}, groupName(view, r)), view.measures.map((m) => h("td.n", {}, measured(m, r[m.name]))))))));

  /** Rows with a bar each, for names of any length. */
  function bars(view) {
    if (view.time) return chart(view);
    const el = h("div.bars", {});
    const note = h("p.dim", {});
    const [m] = view.measures;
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
  function chart(view) {
    const lines = view.show === "line";
    const says = h("p.says", { "aria-live": "polite" });
    const area = h("div.chart", {});
    const below = h("div", {});
    const note = h("p.dim", {});
    let rows = [], at = null, width = 0;
    const say = () => {
      const r = rows[at ?? rows.length - 1];
      says.replaceChildren(...(r ? [h("span.dim", {}, groupName(view, r)), ...view.measures.map((m, i) => h("span", {}, view.measures.length > 1 && h(`i.key.k${i}`, {}), view.measures.length > 1 && h("span.dim", {}, measureName(m)), h("b", {}, measured(m, r[m.name]))))] : []));
    };
    const draw = () => {
      if (!width || !rows.length) return area.replaceChildren();
      const size = parseFloat(getComputedStyle(area).fontSize);
      const height = Math.round(Math.min(280, Math.max(170, width * 0.42)));
      const values = rows.flatMap((r) => view.measures.map((m) => r[m.name])).filter((v) => typeof v === "number");
      const ticks = steps(Math.min(0, ...values), Math.max(0, ...values));
      const said = ticks.map((v) => (Math.abs(ticks.at(-1)) >= 10_000 ? short : numbers).format(v));
      const wide = (s) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0) * size;
      const left = Math.ceil(Math.max(...said.map(wide))) + 8;
      const [top, bottom] = [size * 0.7, height - size * 1.8];
      const y = (v) => bottom - ((v - ticks[0]) / (ticks.at(-1) - ticks[0])) * (bottom - top);
      const band = (width - left) / rows.length;
      const x = (i) => left + band * (i + 0.5);
      const names = rows.map((r) => groupName(view, r, true));
      const every = Math.ceil((Math.max(...names.map(wide)) + size * 0.8) / band);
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
        // Where nothing is known, the line stops.
        let path = "", down = false;
        rows.forEach((r, i) => { const v = r[m.name]; if (typeof v !== "number") return void (down = false); path += `${down ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; down = true; });
        if (view.measures.length === 1 && values.length === rows.length && rows.length > 1) svg.append(s("path", { class: `wash k${k}`, d: `${path}L${x(rows.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z` }));
        svg.append(s("path", { class: `stroke k${k}`, d: path }));
        dots.push(s("circle", { class: `dot k${k}`, r: 5, cx: -9, cy: -9 }));
        svg.append(dots[k]);
      });
      else rows.forEach((r, i) => {
        const v = r[view.measures[0].name] ?? 0;
        const w = Math.max(1, Math.min(24, band - 2));
        const [a, b] = [y(0), y(v)];
        const round = Math.min(4, w / 2, Math.abs(a - b));
        const dir = v < 0 ? -1 : 1;
        const from = x(i) - w / 2;
        columns.push(s("path", { class: "column", d: v ? `M${from} ${a}V${b + round * dir}Q${from} ${b} ${from + round} ${b}H${from + w - round}Q${from + w} ${b} ${from + w} ${b + round * dir}V${a}Z` : "" }));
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
      const move = (e) => { const i = Math.min(rows.length - 1, Math.max(0, Math.floor((e.clientX - svg.getBoundingClientRect().left - left) / band))); if (i !== at) { at = i; point(); } };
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
        rows = filled(view, data);
        area.hidden = !rows.length;
        at = null;
        say();
        draw();
        below.replaceChildren(...(rows.length ? [asTable(view, rows)] : []));
        if (open) below.firstChild.open = true;
        // Without one, a name to tell what the number is.
        note.textContent = rows.length ? "" : t.none;
      },
    };
  }

  const KINDS = { table, cards, board, calendar, numbers: figures, bars, line: chart };
  main.append(h("style", {}, `
.view+.view{margin-top:1.5em}h2,h3,h4{margin:0;line-height:1.5}h2{font-size:1em;margin-bottom:.5em}h3{font-size:1em}h4{font-size:.875em;color:var(--dim);padding:.75em 0 .1em}p{margin:.5em 0}.dim{font-size:.875em}p:empty{display:none}[hidden]{display:none!important}
input[type=search]{width:100%;margin-bottom:.5em}.open{all:unset;cursor:pointer;font-weight:600;border-radius:4px;overflow-wrap:anywhere}.open:focus-visible{outline:3px solid var(--main);outline-offset:2px}
.open::after{content:"";display:inline-block;width:.4em;height:.4em;margin:0 .2em .2em .5em;border:solid var(--dim);border-width:0 1.5px 1.5px 0;rotate:45deg}.open[aria-expanded=true]::after{rotate:-135deg;margin-bottom:-.05em}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th{font-size:.875em;color:var(--dim);font-weight:500;white-space:nowrap}th button{all:unset;cursor:pointer}th button:focus-visible{outline:3px solid var(--main)}th[aria-sort] button{color:var(--ink);font-weight:650}th[aria-sort=ascending] button::after{content:" ↑"}th[aria-sort=descending] button::after{content:" ↓"}
td,th{padding:.55em 1.25em .55em 0;vertical-align:baseline}td:last-child,th:last-child{padding-right:0}td.below{padding:0;border:0}td.below.has{padding-bottom:.75em;border-bottom:1px solid var(--line)}
.details{margin:.25em 0;padding:.75em .875em;border-radius:10px;background:var(--back)}.details dl{display:grid;grid-template-columns:fit-content(40%) 1fr;gap:.4em 1em;margin:0}.details dt{color:var(--dim);font-size:.875em;line-height:1.85}.details dd{margin:0;white-space:pre-wrap}.details img{display:block;max-height:20em;border-radius:8px}
.blocks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15em),1fr));gap:.75em;align-items:start}.block{border:1px solid var(--line);border-radius:11px;padding:.75em .875em;overflow:hidden}.block>img{display:block;width:calc(100% + 1.75em);max-width:none;margin:-.75em -.875em .75em;aspect-ratio:3/2;object-fit:cover}.block>p{display:flex;gap:.75em;justify-content:space-between;margin:.25em 0 0;font-size:.9375em}.block>p .dim{flex:none}.block>p :last-child{text-align:right}.block .details{margin:.75em -.35em -.1em}
.board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(min(15em,78vw),1fr);gap:.75em;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x proximity}.board section{scroll-snap-align:start;background:var(--back);border-radius:12px;padding:.625em}.board h3{padding:0 .25em .5em}.board .block{background:var(--card);margin-top:.5em}
.turn{display:flex;align-items:center;gap:.5em;margin-bottom:.5em}.turn h3{flex:1;text-align:center}.turn button{min-width:44px;font-size:1.25em;line-height:1}.month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px;text-align:center}
.day{display:flex;flex-direction:column;align-items:center;gap:3px;min-height:44px;padding:.35em .1em;border-radius:9px;background:none;font-weight:400}.day b{font-weight:400;min-width:1.7em;line-height:1.7;border-radius:1em}.day.full b{font-weight:700}.day.today b{background:var(--main);color:var(--on-main)}.day[aria-pressed=true]{background:color-mix(in srgb,var(--ink) 9%,transparent)}.dots{display:flex;gap:3px;height:5px}.dots i{width:5px;height:5px;border-radius:50%;background:var(--main)}.names{display:none}
.line{border-top:1px solid var(--line)}.line .top{display:flex;flex-wrap:wrap;gap:.1em .75em;align-items:baseline;padding:.55em 0}.line time{font-variant-numeric:tabular-nums}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9em),1fr));gap:1em 1.25em}.figures div{display:flex;flex-direction:column}.figures strong{font-size:2em;line-height:1.25;letter-spacing:-.02em}.figures small{font-size:.5em;font-weight:500;letter-spacing:0;margin-left:.25em}
.bars{display:grid;gap:.7em}.bars>div{display:grid;grid-template-columns:1fr auto;gap:.15em .75em}.bars b{font-variant-numeric:tabular-nums}.bars i{grid-column:1/-1;height:10px}.bars u{display:block;height:100%;min-width:2px;background:var(--main);border-radius:0 4px 4px 0}.bars u.minus{border-radius:4px 0 0 4px;background:var(--alert)}
.says{display:flex;flex-wrap:wrap;gap:.1em 1em;align-items:baseline;margin:0 0 .25em}.says>span:not(.dim){display:inline-flex;gap:.4em;align-items:baseline}.says b{font-size:1.25em;line-height:1.4}.key{width:12px;height:3px;border-radius:2px;align-self:center;background:currentColor}
.k0{color:var(--main)}.k1{color:light-dark(#f47230,#e76624)}.k2{color:light-dark(#00b894,#00a888)}.chart{min-height:170px;font-size:.8125em}.text>:first-child{margin-top:0}.text>:last-child{margin-bottom:0}.text{white-space:normal}svg{display:block;touch-action:pan-y;border-radius:4px}svg text{fill:var(--dim);font-size:1em;font-variant-numeric:tabular-nums}.grid{stroke:var(--line)}.zero{stroke:color-mix(in srgb,var(--ink) 40%,transparent)}.mark{stroke:var(--dim)}path.stroke{fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.wash{fill:currentColor;opacity:.1}.dot{fill:currentColor;stroke:var(--card);stroke-width:2}.column{fill:var(--main)}.column.off{opacity:.4}
details{margin-top:.5em}summary{cursor:pointer;color:var(--dim);font-size:.875em;padding:.5em 0}
@media(min-width:40em){.month{text-align:left;gap:4px}.day{align-items:stretch;min-height:6em;border:1px solid var(--line);padding:.35em;text-align:left;justify-content:flex-start}.day b{align-self:flex-start;text-align:center}.dots{display:none}.names{display:grid;gap:2px;font-size:.8125em;line-height:1.4}.names span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.names span:not(.dim){background:color-mix(in srgb,var(--main) 14%,transparent);border-radius:4px;padding:.1em .35em}}
@media(max-width:34em){table:not(.plain),table:not(.plain) tbody{display:block}table:not(.plain) thead{display:none}table:not(.plain) tr:not(.under){display:flex;flex-wrap:wrap;gap:.05em 1em;padding:.65em 0 0}table:not(.plain) tr:not(.under) td{display:block;padding:0;border:0;text-align:left;white-space:normal}table:not(.plain) td:first-child{flex:1 0 100%}table:not(.plain) td[data-l]::before{content:attr(data-l) " ";color:var(--dim);font-size:.875em}table:not(.plain) td.none{display:none!important}table:not(.plain) tr.under{display:block}table:not(.plain) td.below{display:block;border-bottom:1px solid var(--line);padding:.65em 0 0}}`));
  const parts = views.map((view) => {
    const part = KINDS[view.show](view);
    main.append(h("section.view", {}, view.title && h("h2", {}, view.title), part.el));
    return { view, part };
  });
  banto.show((data) => {
    // Once a record has gone, so has its place.
    for (const [key, { box }] of opened) if (!box.isConnected) opened.delete(key);
    for (const { view, part } of parts) part.show(data[view.key] ?? [], data.more.includes(view.key));
    for (const { box, read } of opened.values()) if (box.isConnected) read();
  });
})();
