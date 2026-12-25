/* ---- What belongs to what ---- */
Object.assign(t, ja ? { fold: "開く・閉じる", unfold: "すべて開く", foldAll: "すべて閉じる" } : { fold: "Open or close", unfold: "Open all", foldAll: "Close all" });

/** Records under the one they refer to. What refers to nothing here, or goes round in a circle, stands at the top. */
function grown(view, rows) {
  const all = new Map(rows.map((r) => [r.id, { r, under: [], up: null }]));
  for (const o of all.values()) {
    const up = all.get(place(o.r[view.parent]));
    let p = up;
    while (p && p !== o) p = p.up;
    if (up && !p) { o.up = up; up.under.push(o); }
  }
  const roots = [...all.values()].filter((o) => !o.up);
  // First the ones above, so that adding up from the last to the first finds everything below done.
  const order = [];
  const walk = [...roots].reverse();
  while (walk.length) { const o = walk.pop(); o.deep = o.up ? o.up.deep + 1 : 0; order.push(o); walk.push(...[...o.under].reverse()); }
  for (const o of [...order].reverse()) { o.sum = (view.value ? Number(o.r[view.value] ?? 0) : 0) + o.under.reduce((n, u) => n + u.sum, 0); o.leaves = Math.max(1, o.under.reduce((n, u) => n + u.leaves, 0)); }
  return { roots, order };
}

function tree(view) {
  const closed = new Set();
  let begun = false;
  const part = complete(view, "div.tree", (rows) => {
    const { roots, order } = grown(view, rows);
    if (!order.length) return [];
    // A large one begins with its first two levels.
    if (!begun && order.length > 60) for (const o of order) if (o.deep === 1 && o.under.length) closed.add(o.r.id);
    begun = true;
    const m = { unit: view.unit };
    const folds = [];
    const line = (o) => {
      const below = h("div.twigs", { hidden: closed.has(o.r.id) });
      const fold = h("button.fold", { type: "button", "aria-label": t.fold, "aria-expanded": String(!closed.has(o.r.id)), disabled: !o.under.length, onclick: () => set(closed.has(o.r.id)) });
      const fill = () => { if (!below.firstChild) below.append(...o.under.map(line)); };
      const set = (open) => { open ? (closed.delete(o.r.id), fill()) : closed.add(o.r.id); below.hidden = !open; fold.setAttribute("aria-expanded", String(open)); };
      if (o.under.length) folds.push(set);
      const box = lineOf(view, o.r, fold, undefined, "div.twig");
      const beside = view.value ? h("b", {}, measured(m, Number(o.sum.toPrecision(12)))) : o.under.length > 0 && h("small.dim", {}, String(o.under.length));
      if (beside) box.firstChild.append(beside);
      if (!closed.has(o.r.id)) fill();
      return h("div", {}, box, below);
    };
    const lines = roots.map(line);
    const all = (open) => { for (let i = 0; i < folds.length; i++) folds[i](open); };
    return [order.length > 8 && h("p.keys", {}, h("button.small", { type: "button", onclick: () => all(true) }, t.unfold), h("button.small", { type: "button", onclick: () => all(false) }, t.foldAll)), ...lines];
  });
  return part;
}

const TREE_MAX = 400;
/** Boxes from top to bottom. The last ones stand below each other, so that a wide team does not run off the page. */
const org = (view) => whole(view, laidOut(view, "div.scroll.free1", (rows, pick) => {
  const { roots } = grown(view, rows.slice(0, TREE_MAX));
  const box = (o) => { const id = view.image && [o.r[view.image] ?? []].flat()[0]; return h("button.card1", { type: "button", ...opens(pick, o.r) }, id && picture(id, ""), h("b", {}, titleOf(view, o.r)), smalls(view, o.r)); };
  const node = (o) => h("li", {}, box(o), o.under.length > 0 && h(`ul${o.under.every((u) => !u.under.length) && (o.under.length > 2 || o.deep > 0) ? ".column" : ""}`, {}, o.under.map(node)));
  // Whoever stands alone says little here, so they come after the others.
  const lone = roots.length > 1 ? roots.filter((o) => !o.under.length) : [];
  const tall = roots.filter((o) => !lone.includes(o));
  return [tall.map((o) => h("ul.org", {}, node(o))), lone.length > 0 && h("div.loose1", {}, lone.map(box))];
}, { after: (frame) => { const first = frame.querySelector(".card1"); if (first) frame.scrollLeft = first.offsetLeft + first.offsetWidth / 2 - frame.clientWidth / 2; } }));

/** Branches from the middle to both sides, or on a phone to one. */
function mindmap(view) {
  const { pick, el: holder } = pickable(view);
  const frame = scrolled("div.scroll.free1");
  holder.prepend(frame);
  let roots = [];
  const { el: watch, again } = sized((_, width, size) => {
    if (!roots.length) return frame.replaceChildren();
    // Several at the top hang together by the name of the display.
    const top = roots.length === 1 ? roots[0] : { r: null, under: roots, leaves: roots.reduce((n, o) => n + o.leaves, 0) };
    const both = width / size > 44;
    const [row, gap] = [2.3, 2];
    const name = (o) => (o.r ? titleOf(view, o.r) : (view.title ?? "●"));
    const wide = (o) => Math.min(13, wideOf(name(o)) * (o === top ? 1.1 : 1) + 1.6);
    const half = Math.ceil(top.leaves / 2);
    const [right, left] = [[], []];
    let n = 0;
    for (const o of top.under) { (!both || n < half ? right : left).push(o); n += o.leaves; }
    const out = [];
    const lay = (list, dir) => {
      let y = 0;
      const put = (o, x, k) => {
        const w = wide(o);
        const from = y;
        for (const u of o.under) put(u, x + w + gap, k);
        if (!o.under.length) y += row;
        const at = o.under.length ? (o.under[0].y + o.under.at(-1).y) / 2 : from + row / 2;
        Object.assign(o, { x, y: at, w, dir, k });
        out.push(o);
      };
      list.forEach((o, i) => put(o, 0, (dir > 0 ? 0 : right.length) + i));
      return y;
    };
    const tall = Math.max(lay(right, 1), lay(left, -1), 3);
    for (const [list, dir] of [[right, 1], [left, -1]]) { const high = list.reduce((n, o) => n + o.leaves, 0) * row; for (const o of out) if (o.dir === dir) o.y += (tall - high) / 2; }
    const far = (dir) => Math.max(0, ...out.filter((o) => o.dir === dir).map((o) => o.x + o.w));
    const w0 = wide(top);
    const start = left.length ? far(-1) + gap : 0;
    const lines = [];
    const px = (o) => (o === top ? start : o.dir > 0 ? start + w0 + gap + o.x : start - gap - o.x - o.w);
    top.y = tall / 2;
    top.w = w0;
    const total = start + w0 + (right.length ? gap + far(1) : 0);
    const svg = s("svg", { viewBox: `0 0 ${total} ${tall}`, "aria-hidden": "true" });
    for (const o of [top, ...out]) for (const u of o.under) {
      const [x1, x2] = u.dir > 0 ? [px(o) + o.w, px(u)] : [px(o), px(u) + u.w];
      svg.append(s("path", { class: `branch c${u.k % 7}`, "vector-effect": "non-scaling-stroke", d: `M${x1} ${o.y}C${(x1 + x2) / 2} ${o.y} ${(x1 + x2) / 2} ${u.y} ${x2} ${u.y}` }));
    }
    for (const o of [top, ...out]) lines.push(h(`button.leaf${o === top ? ".top0" : `.c${o.k % 7}`}`, { type: "button", style: `left:${px(o)}em;top:${o.y}em;width:${o.w}em`, title: name(o), ...(o.r ? opens(pick, o.r) : { disabled: true }) }, h("span", {}, name(o))));
    frame.replaceChildren(h("div.mind", { style: `width:${total}em;height:${tall}em` }, svg, lines));
    frame.scrollLeft = left.length ? (frame.scrollWidth - frame.clientWidth) * ((start + w0 / 2) / total) : 0;
    pick.mark();
  });
  watch.className = "watch";
  const part = complete(view, "div", (rows) => { ({ roots } = grown(view, rows.slice(0, TREE_MAX))); again(); return roots.length ? [h("span", {})] : []; });
  return { ...part, el: h("div", {}, watch, holder, part.el) };
}

const PEOPLE_MAX = 60;
/** What hangs together stands together: each pushes the others away, and every line pulls. The same data always gives the same picture. */
const network = (view) => {
  const [m] = view.measures;
  const ends = (r) => [view.by, view.across].map((by) => place(r[by.name]));
  const read = (data) => { const rows = data.filter((r) => { const [a, b] = ends(r); return r[m.name] > 0 && a && b && a !== b; }); return Object.assign(rows, { more: new Set(rows.flatMap(ends)).size > PEOPLE_MAX }); };
  const kinds2 = view.by.to !== view.across.to || view.by.type !== "ref";
  return pictured(view, read, (rows, width, size) => {
    const all = new Map();
    const node = (by, r, side) => { const id = place(r[by.name]); const one = all.get(id) ?? { id, name: groupName({ by }, r), v: 0, sides: new Set() }; one.v += r[m.name]; one.sides.add(side); all.set(id, one); return one; };
    let links = rows.map((r) => ({ a: node(view.by, r, 0), b: node(view.across, r, 1), v: r[m.name] }));
    const nodes = [...all.values()].sort((a, b) => b.v - a.v).slice(0, PEOPLE_MAX);
    links = links.filter((l) => nodes.includes(l.a) && nodes.includes(l.b));
    const height = Math.min(620, Math.max(320, Math.min(width * 0.75, 180 + nodes.length * 14)));
    const n = nodes.length;
    const far = Math.sqrt((width * height) / Math.max(4, n)) * 0.62;
    nodes.forEach((o, i) => { const a = i * 2.399963; const d = Math.sqrt((i + 0.5) / n) * 0.42; o.x = width * (0.5 + d * Math.cos(a)); o.y = height * (0.5 + d * Math.sin(a)); });
    const most = Math.max(...links.map((l) => l.v), 1);
    for (let step = 0; step < 260; step++) {
      const heat = Math.min(width, height) * 0.09 * (1 - step / 260);
      for (const o of nodes) { o.dx = (width / 2 - o.x) * 0.03; o.dy = (height / 2 - o.y) * 0.05; }
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const [p, q] = [nodes[i], nodes[j]]; const [x, y] = [p.x - q.x || 0.01, p.y - q.y || 0.01]; const d = Math.hypot(x, y); const f = (far * far) / (d * d); p.dx += x * f; p.dy += y * f; q.dx -= x * f; q.dy -= y * f; }
      for (const { a, b, v } of links) { const [x, y] = [a.x - b.x, a.y - b.y]; const f = (Math.hypot(x, y) / far) * (0.5 + 0.5 * (v / most)); a.dx -= x * f; a.dy -= y * f; b.dx += x * f; b.dy += y * f; }
      for (const o of nodes) { const d = Math.hypot(o.dx, o.dy) || 1; const by = Math.min(d, heat) / d; o.x = Math.min(width - size * 3, Math.max(size * 3, o.x + o.dx * by)); o.y = Math.min(height - size * 2.4, Math.max(size * 1.2, o.y + o.dy * by)); }
    }
    // The whole picture fills the room there is.
    for (const [key, long, a, b] of [["x", width, size * 3.5, size * 3.5], ["y", height, size * 1.2, size * 2.6]]) { const all = nodes.map((o) => o[key]); const [low, high] = [Math.min(...all), Math.max(...all)]; if (high - low > 1) for (const o of nodes) o[key] = a + ((o[key] - low) / (high - low)) * (long - a - b); }
    const sizeOf = (o) => 5 + 11 * Math.sqrt(o.v / nodes[0].v);
    // Nobody stands on another.
    for (let round = 0; round < 40; round++) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const [p, q] = [nodes[i], nodes[j]];
      const [x, y] = [q.x - p.x || 0.01, q.y - p.y || 0.01];
      const [d, least] = [Math.hypot(x, y), sizeOf(p) + sizeOf(q) + (i < 6 ? size * 1.3 : 3)];
      if (d >= least) continue;
      const by = (least - d) / 2 / d;
      p.x -= x * by; p.y -= y * by; q.x += x * by; q.y += y * by;
    }
    const taken = nodes.map((o) => { const r = sizeOf(o); return [o.x - r, o.y - r, o.x + r, o.y + r]; });
    /** A name that would lie on another is left away. It still comes under the mouse, and on a tap. */
    const free = (x, y, w) => { const here = [x - w / 2, y - size, x + w / 2, y + 2]; if (taken.some((o) => o[0] < here[2] && o[2] > here[0] && o[1] < here[3] && o[3] > here[1])) return false; taken.push(here); return true; };
    const svg = svgOf(width, height, view.title);
    // Two kinds have two colors. Where each can be on both sides, there is one kind.
    const mixed = nodes.some((o) => o.sides.size > 1);
    const near = (o, on, name) => { name.classList.toggle("near1", on); for (const g of svg.querySelectorAll("[data-a]")) g.classList.toggle("off1", on && ![g.dataset.a, g.dataset.b].includes(o.id)); };
    for (const { a, b, v } of links) { const line = s("line", { class: "tie", x1: a.x, y1: a.y, x2: b.x, y2: b.y, "stroke-width": 1 + 5 * (v / most), "data-a": a.id, "data-b": b.id }); line.append(s("title", {}, `${a.name} – ${b.name}  ${measured(m, v)}`)); svg.append(line); }
    // No circle and no line lies on a name.
    const names = [];
    for (const o of nodes) {
      const [r, said] = [sizeOf(o), cutTo(o.name, 9)];
      const y = o.y + r + size;
      const name = s("text", { class: `ink halo${free(o.x, y, wideOf(said) * size) ? "" : " only1"}`, x: o.x, y, "text-anchor": "middle" }, said);
      const g = s("circle", { class: `node ${mixed || o.sides.has(0) ? "c0" : "c1"}`, cx: o.x, cy: o.y, r }, s("title", {}, `${o.name}  ${measured(m, o.v)}`));
      g.addEventListener("pointerenter", () => near(o, true, name));
      g.addEventListener("pointerdown", () => near(o, true, name));
      g.addEventListener("pointerleave", () => near(o, false, name));
      svg.append(g);
      names.push(name);
    }
    svg.append(...names);
    return svg;
  }, { keys: kinds2 && keysOf([[view.by.label, "c0"], [view.across.label, "c1"]].filter(([name]) => name)) });
};

Object.assign(kinds, { tree, org, mindmap, network });
css.push(`
.small{font-size:.875em;min-height:36px;padding:.2em .9em}.twig>.top{display:flex;align-items:center;gap:.75em;padding:.3em 0;border-top:1px solid var(--line)}.twig>.top>b{font-variant-numeric:tabular-nums}.twig .body1>.open{min-width:0}.twigs{margin-left:.95em;padding-left:.85em;border-left:1.5px solid var(--line)}.twigs .twigs .twigs .twigs .twigs{margin-left:.2em;padding-left:.2em}.fold{min-height:32px;min-width:32px;margin:0 -.5em 0 -.4em;padding:0;background:none;border:0;display:grid;place-items:center;color:var(--ink)}.fold::before{content:"";width:.5em;height:.5em;border:solid currentColor;border-width:0 2px 2px 0;rotate:-45deg;transition:rotate .15s}.fold[aria-expanded=true]::before{rotate:45deg}.fold:disabled::before{border:0;border-radius:50%;background:color-mix(in srgb,var(--ink) 30%,transparent);width:.4em;height:.4em}
.org,.org ul{list-style:none;margin:0;padding:0;display:flex;justify-content:center}.org{width:max-content;min-width:100%;padding:.25em 0 1em}.org li{display:flex;flex-direction:column;align-items:center;position:relative;padding:0 .4em}.org ul{position:relative;padding-top:2.2em}.org ul::before{content:"";position:absolute;top:0;left:50%;height:1.1em;border-left:1.5px solid var(--dim)}.org ul:not(.column)>li::before{content:"";position:absolute;top:-1.1em;left:0;right:0;border-top:1.5px solid var(--dim)}.org ul:not(.column)>li:first-child::before{left:50%}.org ul:not(.column)>li:last-child::before{right:50%}.org ul:not(.column)>li::after{content:"";position:absolute;top:-1.1em;left:50%;height:1.1em;border-left:1.5px solid var(--dim)}.org ul:not(.column)>li:only-child::before{display:none}.org .column{flex-direction:column;align-items:center;gap:.4em;padding-top:1.1em}.org .column>li{width:100%}
.card1{display:flex;flex-direction:column;align-items:center;gap:0;width:9.5em;min-height:44px;padding:.45em .5em;border:1px solid var(--line);border-top:3px solid var(--main);border-radius:9px;background:var(--card);color:var(--ink);line-height:1.35;font-weight:400;text-align:center;box-shadow:0 1px 3px #0001}.column .card1{border-top:1px solid var(--line);width:100%;min-width:9.5em}.card1 b{font-weight:650;font-size:.9375em;overflow-wrap:anywhere}.card1 small{color:var(--dim);font-size:.8125em}.card1 img{width:3em;height:3em;border-radius:50%;object-fit:cover;margin:.2em 0}.card1[aria-pressed=true]{outline:2px solid var(--main)}.loose1{display:flex;flex-wrap:wrap;gap:.6em}
.watch{min-height:0!important;height:0}.mind{position:relative;margin:auto}.mind svg{position:absolute;inset:0;width:100%;height:100%}.branch{fill:none;stroke:currentColor;stroke-width:2.5;opacity:.7}.leaf{position:absolute;transform:translateY(-50%);min-height:0;height:1.9em;padding:0 .6em;border:1.5px solid currentColor;border-radius:1em;background:color-mix(in srgb,currentColor 14%,var(--card));font-weight:500;line-height:1.5;overflow:hidden}.leaf span{display:block;color:var(--ink);font-size:.9375em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.top0{background:var(--main);border-color:var(--main);opacity:1;height:2.4em}.top0 span{color:var(--on-main);font-weight:650;font-size:1em}.leaf[aria-pressed=true]{outline:2px solid currentColor}
.tie{stroke:color-mix(in srgb,var(--ink) 28%,var(--card))}circle.node{stroke:var(--card);stroke-width:2}.off1{opacity:.12}.only1{display:none}.near1.only1{display:inline}
`);
