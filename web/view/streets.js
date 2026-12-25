/* ---- A map with streets, drawn by Leaflet. Only its pictures come from outside, and they are asked for by their place and nothing else. ---- */
Object.assign(t, ja
  ? { noStreets: "背景の地図を読み込めませんでした。場所は正しく出ています", beyond: "ここは、ワークスペースに置いた地図の範囲の外です", unplaced: (n) => `場所の入っていないもの：${n}件`, twoFingers: "地図は 2 本の指で動かせます", nearer: "近づく", farther: "離れる", allOfThem: "全体", outside: "地図アプリで開く", gsi: "地理院タイルに地点を追記", these: (n) => `ここに${n}件` }
  : { noStreets: "The map behind could not be loaded. The places are where they belong", beyond: "This is outside of the map kept in the workspace", unplaced: (n) => `Without a place: ${n}`, twoFingers: "Move the map with two fingers", nearer: "Closer", farther: "Farther", allOfThem: "All", outside: "Open in a map app", these: (n) => `${n} here` });

const { L } = window;
/** Pins nearer to each other than this stand together as one with their number. */
const TOGETHER = 44;
const NAMES_MOST = 30;
function map(view) {
  const { pick, el: holder } = pickable(view);
  const { source, route } = view;
  const touch = matchMedia("(pointer: coarse)").matches;
  const board = h("div.streets", {});
  const [hint, failed, lost] = [h("div.fingers", { hidden: true }, t.twoFingers), h("p.dim", { role: "status" }), h("p.dim", {})];
  let rows = [];
  let known = "";
  let to = null;
  let names = null;
  const at = (r) => [r[view.y.name], r[view.x.name]];
  const everywhere = () => to.fitBounds(L.latLngBounds(rows.map(at)), { paddingTopLeft: [36, 48], paddingBottomRight: [70, 44], maxZoom: 16, animate: false });

  /** Once it has a size and something to show. */
  function begin() {
    // One finger scrolls the page, as everywhere. Otherwise nobody gets past the map on a phone.
    to = L.map(board, { dragging: !touch, scrollWheelZoom: false, zoomControl: false, zoomSnap: touch ? 0 : 1, minZoom: source.min, maxZoom: source.max, worldCopyJump: true, attributionControl: false, fadeAnimation: !matchMedia("(prefers-reduced-motion: reduce)").matches });
    const credit = h("div.credit", {});
    const whose = (source.gsi && t.gsi) || source.credit;
    const thank = () => credit.replaceChildren(...[whose].flat().flatMap((one) => (typeof one === "string" ? (source.link ? h("a", { href: source.link }, one) : one) : [h("a", { href: one.link }, one.name), " "])), source.far && to.getZoom() < source.far.below ? ` ${source.far.credit}` : "");
    const button = (label, sign, act) => h("button", { type: "button", "aria-label": label, title: label, onclick: act }, sign);
    const buttons = h("div.zoom1", {}, button(t.nearer, "+", () => to.zoomIn()), button(t.farther, "−", () => to.zoomOut()), button(t.allOfThem, "⤢", everywhere));
    L.DomEvent.disableClickPropagation(buttons);
    board.append(buttons, credit, hint);
    // With a mouse, the wheel scrolls the page until somebody has pressed the map.
    to.on("click", () => to.scrollWheelZoom.enable());
    board.addEventListener("mouseleave", () => to.scrollWheelZoom.disable());
    let first = null;
    let timer = 0;
    board.addEventListener("touchstart", (e) => { first = e.touches.length === 1 ? e.touches[0].clientX : null; hint.hidden = true; }, { passive: true });
    board.addEventListener("touchmove", (e) => {
      // Whoever pushes it sideways means the map, and whoever moves up and down the page.
      if (e.touches.length > 1 || first === null || Math.abs(e.touches[0].clientX - first) < 30) return;
      hint.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(() => (hint.hidden = true), 1500);
    }, { passive: true });
    to.on("movestart zoomstart", () => pick.clear());
    to.on("zoomend moveend", () => { thank(); pins(); });
    everywhere();
    layer.addTo(to);
    line.addTo(to);
    pins();
    // Last, since the places are there whatever becomes of what lies behind them.
    const { ground, names: written } = source.url ? { ground: L.tileLayer(source.url, { minZoom: source.min, maxZoom: source.max, className: "ground1" }) } : groundOf(source, board);
    ground.on("tileerror", () => (failed.textContent = t.noStreets));
    ground.on("tileload", () => (failed.textContent = ""));
    ground.on("load", () => { const tiles = [...board.querySelectorAll(".ground2 canvas")]; if (tiles.length && tiles.every((one) => one.rough)) failed.textContent = t.beyond; });
    ground.addTo(to);
    names = written?.addTo(to);
    pins();
  }

  const layer = L.layerGroup();
  const line = L.polyline([], { className: "route1", interactive: false });
  /** All that is on the screen, those close together as one. */
  function pins() {
    if (!to.hasLayer(layer)) return;
    const seen = to.getBounds().pad(0.2);
    const groups = [];
    rows.forEach((r, i) => {
      if (!seen.contains(at(r))) return;
      const p = to.latLngToContainerPoint(at(r));
      const near = to.getZoom() < source.max && groups.find((g) => Math.hypot(g.p.x - p.x, g.p.y - p.y) < (route ? TOGETHER / 2 : TOGETHER));
      if (near) near.items.push([r, i]);
      else groups.push({ p, items: [[r, i]] });
    });
    layer.clearLayers();
    const named = groups.length <= NAMES_MOST;
    for (const { items } of groups) {
      const [r, i] = items[0];
      const alone = items.length === 1;
      const title = alone ? titleOf(view, r) : t.these(items.length);
      const icon = alone
        ? h(`div.pin1.${hue(view, r)}`, {}, h("i", {}, h("b", {}, route ? String(i + 1) : "")), named && h("span", {}, cutTo(titleOf(view, r), 10)))
        : h("div.many1", {}, h("b", {}, String(items.length)));
      const pin = L.marker(alone ? at(r) : L.latLngBounds(items.map(([one]) => at(one))).getCenter(), { icon: L.divIcon({ html: icon, className: "spot2", iconSize: alone ? [30, 38] : [42, 42], iconAnchor: alone ? [15, 37] : [21, 21] }), title, alt: title, riseOnHover: true }).addTo(layer);
      const el = pin.getElement();
      if (alone) {
        el.dataset.id = r.id;
        pin.on("click", () => {
          to.scrollWheelZoom.enable();
          pick.press(r, el);
          if (!pick.el.hidden) pick.el.append(h("p", {}, h("a", { href: `https://www.google.com/maps/search/?api=1&query=${at(r).join(",")}` }, t.outside)));
        });
      } else pin.on("click", () => { const box = L.latLngBounds(items.map(([one]) => at(one))); to.getBoundsZoom(box) > to.getZoom() ? to.fitBounds(box, { padding: [50, 50], maxZoom: source.max }) : to.setView(box.getCenter(), source.max); });
    }
    // The names of the map make room for the pins, and for what stands under them.
    names?.leave(groups.map(({ items: [[r], ...more] }) => {
      const { x, y } = to.latLngToLayerPoint(more.length ? L.latLngBounds([r, ...more.map(([one]) => one)].map(at)).getCenter() : at(r));
      const half = more.length ? 24 : Math.max(16, named ? wideOf(cutTo(titleOf(view, r), 10)) * 6.5 : 0);
      return more.length ? [x - half, y - half, x + half, y + half] : [x - half, y - 38, x + half, y + (named ? 20 : 2)];
    }));
    pick.mark();
  }

  const { el, again } = sized((_, width) => {
    board.style.height = `${Math.round(Math.min(600, Math.max(360, width * 0.6)))}px`;
    if (to) to.invalidateSize({ animate: false });
    else begin();
    line.setLatLngs(route ? rows.map(at) : []);
    // What is new comes into sight. When nothing moved, whoever looks somewhere stays there.
    const now = rows.map((r) => `${r.id} ${at(r)}`).join();
    if (known && now !== known && !rows.some((r) => to.getBounds().contains(at(r)))) everywhere();
    known = now;
    pins();
  });
  el.append(board);
  holder.prepend(el);
  const part = complete(view, "div", (all) => {
    const inPlace = ({ [view.x.name]: x, [view.y.name]: y }) => typeof x === "number" && typeof y === "number" && Math.abs(x) <= 180 && Math.abs(y) <= 85;
    rows = all.filter(inPlace);
    if (route) rows.sort((a, b) => (a[route] > b[route] ? 1 : a[route] < b[route] ? -1 : 0));
    lost.textContent = all.length > rows.length ? t.unplaced(all.length - rows.length) : "";
    el.hidden = !rows.length;
    if (rows.length) again();
    return rows.length ? [h("span", {})] : [];
  });
  return { ...part, el: h("div", {}, h("div", {}, legendOf(view)), holder, failed, lost, part.el) };
}

Object.assign(kinds, { map });
css.push(`
.streets{border-radius:14px;overflow:hidden;isolation:isolate;z-index:0;background:color-mix(in srgb,var(--ink) 6%,var(--card));font:inherit}.streets img{max-width:none!important}.streets b{font-weight:700}
.spot2{background:none;border:0}.pin1{position:relative}.pin1 i{position:absolute;left:2px;top:2px;width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:currentColor;box-shadow:0 0 0 2px #fff,0 2px 5px 1px #0006;display:grid;place-items:center}.pin1 b{transform:rotate(45deg);font:700 12px/1 system-ui;font-style:normal;color:#fff;min-width:9px;min-height:9px;text-align:center}.pin1 b:empty{border-radius:50%;background:#fff}
.pin1 span{position:absolute;left:15px;top:39px;transform:translateX(-50%);white-space:nowrap;font-size:.75rem;line-height:1.3;font-weight:650;color:#14181f;--halo:#fff;text-shadow:0 0 3px var(--halo),0 0 3px var(--halo),0 0 2px var(--halo),0 0 2px var(--halo)}.night1 .pin1 span{color:#fff;--halo:#14181f}.spot2[aria-pressed=true]{z-index:9999!important}.spot2[aria-pressed=true] i{box-shadow:0 0 0 3px #fff,0 0 0 6px currentColor}.spot2:focus-visible{outline:3px solid var(--main);outline-offset:2px;border-radius:8px}
.many1{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;background:var(--main);color:var(--on-main);box-shadow:0 0 0 3px #fff,0 0 0 7px color-mix(in srgb,var(--main) 35%,transparent),0 3px 8px 5px #0003;font-size:.875rem;box-sizing:border-box}
.route1{stroke:var(--main);stroke-width:4;stroke-opacity:.75;stroke-dasharray:1 8;fill:none}
.zoom1{position:absolute;right:10px;top:10px;z-index:1001;display:grid;gap:1px;border-radius:10px;overflow:hidden;box-shadow:0 1px 6px #0004}.zoom1 button{width:44px;min-height:44px;padding:0;border-radius:0;background:var(--card);color:var(--ink);font-size:1.25rem;font-weight:500}
.credit{position:absolute;right:0;bottom:0;z-index:1001;max-width:100%;box-sizing:border-box;padding:.1em .5em;background:#fffc;color:#222;font-size:.6875rem;line-height:1.5;border-radius:6px 0 0 0}.credit a{color:inherit}.night1 .credit{background:#14181fcc;color:#cfd4da}
.fingers{position:absolute;inset:0;z-index:1002;display:grid;place-items:center;background:#0007;color:#fff;font-weight:600;pointer-events:none}.fingers[hidden]{display:none}
@media(prefers-color-scheme:dark){.ground1{filter:brightness(.82)}}
`);
