/** How far one press goes in each span. */
const STEP = { day: ["d", 1], week: ["d", 7], month: ["d", 28], quarter: ["m", 1], year: ["m", 3], calendar: ["m", 1] };

const shifted = (v, [unit, by], times) => { const at = new Date(`${v}T00:00Z`); unit === "m" ? at.setUTCMonth(at.getUTCMonth() + by * times) : at.setUTCDate(at.getUTCDate() + by * times); return iso(at); };

const FULL = 200;

/** A row of buttons with the days of a week or a month. */
const weekdays = (form) => Array.from({ length: 7 }, (_, i) => h("span.dim", {}, dated(new Date(Date.UTC(2024, 0, 7 + i)), { weekday: form }, "UTC")));

const SLOTS = 3;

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
      const rest = besides(view, r);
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

Object.assign(kinds, { calendar, week, gantt });
css.push(`
.holder>*{transition:opacity .15s}.holder.wait>*{opacity:.45}.month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px;text-align:center}
.day{display:flex;flex-direction:column;align-items:center;gap:3px;min-height:44px;padding:.35em .1em;border-radius:9px;background:none;font-weight:400}.day b{font-weight:400;min-width:1.7em;line-height:1.7;border-radius:1em}.day.full b{font-weight:700}.day.today b{background:var(--main);color:var(--on-main)}.day[aria-pressed=true]{background:color-mix(in srgb,var(--ink) 9%,transparent)}.dots{display:flex;gap:3px;height:5px}.dots i{width:5px;height:5px;border-radius:50%;background:currentColor}.strip{margin-bottom:.5em}.strip .day{gap:1px}.strip .dim{font-size:.75em}
.lanes{position:relative;display:grid;grid-template-columns:calc(var(--name)*1em) minmax(var(--wide),1fr);min-width:max-content}.lanes .name{position:sticky;left:0;z-index:2;background:var(--card);padding:.3em .5em .3em 0;font-size:.875em;line-height:1.35;border-bottom:1px solid var(--line);overflow-wrap:anywhere;min-width:0}.track{position:relative;border-bottom:1px solid var(--line);font-size:.875em}.track .bar{height:1.95em;font-size:1em;line-height:1.95em;white-space:nowrap}.track .bar span{display:block;width:fit-content;max-width:100%;overflow:hidden;text-overflow:ellipsis;position:sticky;left:calc(var(--name)*1.143em + .4em)}.after{position:absolute;left:0;top:0;pointer-events:none;overflow:hidden}.after path{fill:none;stroke:var(--dim);stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round}.bar.on{border-radius:5px 0 0 5px}.bar.since{border-left:0;border-radius:0 5px 5px 0}.bar.since.on{border-radius:0}
.ticks{position:relative;height:3em;border-bottom:1px solid var(--line);font-size:.8125em;color:var(--dim)}.ticks span{position:absolute;bottom:.2em;padding-left:.3em;line-height:1.3;white-space:nowrap}.ticks small{display:block;font-size:.875em}.ticks .today{color:var(--ink);font-weight:700}.behind{position:absolute;inset:0 0 0 calc(var(--name)*1em)}.behind i{position:absolute;top:0;bottom:0;border-left:1px solid var(--line)}.behind .free{background:color-mix(in srgb,var(--ink) 4%,transparent)}.behind .now{border-left:2px solid var(--alert)}
.week{display:grid;min-width:max-content}.week .name{position:sticky;left:0;z-index:2;background:var(--card)}.week .head{text-align:center;padding:.35em 0;font-size:.875em;color:var(--dim)}.week .today span{background:var(--main);color:var(--on-main);border-radius:1em;padding:.15em .6em;font-weight:600}.hours,.col{position:relative;height:var(--high)}.hours span{position:absolute;font-size:.75em;color:var(--dim);line-height:1;padding-top:.2em}.col{border-left:1px solid var(--line);background:repeating-linear-gradient(var(--line) 0 1px,transparent 1px 3em)}.col .bar{container-type:inline-size;display:flex;flex-direction:column;align-items:stretch;overflow:clip;white-space:nowrap;font-size:1em;line-height:1.3;padding:.15em .35em;border-top:1px solid var(--card);border-right:1px solid var(--card)}.col .bar>*{flex:none;font-size:.8125em;overflow:hidden;text-overflow:ellipsis}.col .bar small{font-size:.75em;opacity:.8}@container(max-width:4.4em){.col .bar span{white-space:normal;overflow-wrap:anywhere}.col .bar small{display:none}}.col .now{pointer-events:none;position:absolute;left:0;right:0;border-top:2px solid var(--alert)}
.turn select{min-height:44px;padding:.25em .5em;font-size:max(16px,.875em)}.turn button:not([aria-label]){font-size:.875em;min-width:0}
@media(min-width:40em){.month:not(.strip){gap:0;border:solid var(--line);border-width:0 1px 1px 0}.month:not(.strip)>.dim{padding:.3em 0;border-bottom:1px solid var(--line);margin-right:-1px;background:var(--card)}.month>.over{border-top:1px solid var(--line);margin-top:-1px}.month:not(.strip) .day{align-items:stretch;min-height:7em;border-radius:0;border:0;border-left:1px solid var(--line);border-top:1px solid var(--line);margin-top:-1px;padding:.3em 0;text-align:left;justify-content:flex-start}.month:not(.strip) .day b{align-self:flex-start;text-align:center;margin-left:.25em}.month:not(.strip) .dots{display:none}.month:not(.strip) .names{display:grid;gap:2px;font-size:.8125em;line-height:1.55}.names>.dim{padding-left:.5em}.names .name{background:color-mix(in srgb,currentColor 20%,var(--card));border-left:3px solid currentColor;border-radius:4px;margin:0 3px;padding:0 .3em;overflow:hidden;white-space:nowrap}.names .name span{color:var(--ink);display:block;overflow:hidden;text-overflow:ellipsis}.names .name.on{margin-right:-1px;border-radius:4px 0 0 4px}.names .name.since{margin-left:-1px;border-left:0;border-radius:0 4px 4px 0}.names .name.since.on{border-radius:0}.days.whole{display:none}}
`);
