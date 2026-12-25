/*
 * The catalogue. Each display runs in a frame of its own, as on the dashboard (web/dashboard.js), and web/card.js in it asks this page
 * for what it would ask a workspace. Nothing goes out to a network.
 */
import { answer } from "./answers.js";

const made = JSON.parse(document.getElementById("made").textContent);
const ja = made.lang === "ja";
const t = ja
  ? { copied: "コピーしました", select: "選んでコピーしてください", leaves: "本物の画面では、ここから開きます: ", kinds: (n) => `${n}種` }
  : { copied: "Copied", select: "Select it to copy", leaves: "In a workspace this opens: ", kinds: (n) => `${n}` };
const $ = (id) => document.getElementById(id);
const make = (tag, props, ...inner) => { const el = Object.assign(document.createElement(tag), props); el.append(...inner); return el; };
const kindOf = new Map(made.kinds.map((k) => [k.show, k]));

/* ---- Frames ---- */
const frames = new Map();
const pictures = new Map();
const pictureOf = (id) => {
  if (!pictures.has(id)) pictures.set(id, made.files[id] && `data:image/svg+xml,${encodeURIComponent(made.files[id])}`);
  return pictures.get(id);
};
const look = () => {
  const now = getComputedStyle(document.documentElement);
  const value = (name) => now.getPropertyValue(`--${name}`);
  return { "color-scheme": now.colorScheme, "--ink": value("ink"), "--dim": value("dim"), "--line": value("line"), "--back": value("fill"), "--card": value("paper"), "--main": value("main"), "--on-main": value("on-main"), "--alert": value("alert"), "--good": value("good"), "--scale": "1" };
};
const end = "</scr" + "ipt>";
const around = `<!doctype html><meta charset="utf-8"><script>(${made.stand.replace(/^\/\/.*\n/gm, "")})(${Date.parse(made.now)})${end}<script>${made.card}${end}`;

/** Draws one display. height hears how high it is, opens where a link in it leads. */
function frame(kind, { height, opens }) {
  const area = make("iframe", { title: kind.name });
  area.sandbox.add("allow-scripts");
  const { port1: port, port2 } = new MessageChannel();
  const { port2: presses } = new MessageChannel();
  const data = { more: [] };
  for (const [key, name] of Object.entries(kind.answers)) if (made.known[name].rows) data[key] = answer(made.known[name], startOf(kind, key));
  const html = `<main></main><script type="application/json" id="view">${kind.spec}${end}<script>(() => {\n${kind.parts.map((p) => made.parts[p]).join("\n")}})();${end}`;
  const one = {
    area,
    ready: () => area.contentWindow.postMessage({ html, me: { id: "you", name: "" }, lang: made.lang, look: look(), data }, "*", [port2, presses]),
    look: () => port.postMessage({ look: look() }),
    end() { frames.delete(area); port.close(); area.remove(); },
  };
  port.onmessage = ({ data: m }) => {
    if (m.height) return height(m.height);
    if (m.wrong) return console.error(kind.show, m.wrong);
    if (!m.n) return;
    if (m.open) opens?.(m.open);
    port.postMessage({ n: m.n, value: m.load ? answer(made.known[kind.answers[m.load]], m.input) : m.file ? pictureOf(m.file) : null });
  };
  frames.set(area, one);
  area.srcdoc = around;
  return one;
}
/** What stands on the screen at first, for a display that shows a window of time. */
function startOf(kind, key) {
  const [view] = JSON.parse(kind.spec).views;
  if (view.key !== key) return {};
  if (view.spans) { const [from, to] = view.spans[view.span]; return { from, to }; }
  if (view.window) { const [from, to] = view.window; const half = new Date(`${from}T00:00Z`); half.setUTCMonth(half.getUTCMonth() + 6); return { from: half.toISOString().slice(0, 10), to }; }
  return {};
}
const unpack = async (text) => new Response(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
addEventListener("message", async (e) => {
  const one = [...frames.values()].find((f) => f.area.contentWindow === e.source);
  if (!one) return;
  if (e.data === "ready") return one.ready();
  if (!e.data?.fetch) return;
  // The ground of the map: first where its tiles are, then one tile after the other.
  const tile = /^town:(.+)$/.exec(e.data.fetch)?.[1];
  const bytes = tile === undefined ? new TextEncoder().encode(JSON.stringify({ tiles: ["town:{z}/{x}/{y}"] })).buffer : made.town[tile] ? await unpack(made.town[tile]) : null;
  e.ports[0].postMessage(bytes, bytes ? [bytes] : []);
});
const relook = () => frames.forEach((f) => f.look());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", relook);
new MutationObserver(relook).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

/* ---- All of them ---- */
/** As many small ones stay drawn. Beyond that the ones that have been out of sight the longest go. */
const KEEP = 24;
const AT_ONCE = 3;
const small = new Map();
const wanted = new Set();
let drawing = 0;
const near = new IntersectionObserver((list) => {
  for (const { target, isIntersecting } of list) {
    if (!isIntersecting) { wanted.delete(target); continue; }
    const one = small.get(target);
    if (one) { small.delete(target); small.set(target, one); } else wanted.add(target);
  }
  next();
}, { rootMargin: "350px 0px" });
function next() {
  for (const shot of wanted) {
    if (drawing >= AT_ONCE) return;
    wanted.delete(shot);
    drawing++;
    let done = false;
    const ready = () => { if (!done) { done = true; drawing--; next(); } };
    const kind = kindOf.get(shot.dataset.show);
    const width = kind.wide ? 540 : 390;
    const one = frame(kind, { height(high) {
      one.high = high;
      fit(shot);
      // Bars grow for a moment. Whoever looks sees it, and the next ones begin meanwhile.
      if (high > 40) { shot.classList.add("on"); ready(); }
    } });
    one.width = width;
    setTimeout(ready, 4000);
    one.area.tabIndex = -1;
    one.area.inert = true;
    small.set(shot, one);
    fit(shot);
    shot.append(one.area);
  }
  for (const [shot, one] of small) {
    if (small.size <= KEEP) break;
    const { top, bottom } = shot.getBoundingClientRect();
    if (bottom > -350 && top < innerHeight + 350) continue;
    one.end();
    small.delete(shot);
    shot.classList.remove("on");
  }
}
/** As small as its place, in the middle when it is lower than that. */
function fit(shot) {
  const { area, width, high = 600 } = small.get(shot) ?? {};
  if (!area) return;
  const gap = 10;
  const scale = (shot.clientWidth - gap * 2) / width;
  const free = shot.clientHeight - high * scale;
  shot.classList.toggle("fits", free > 0);
  Object.assign(area.style, { width: `${width}px`, height: `${high}px`, transform: `translate(${gap}px,${Math.max(gap, free / 2)}px) scale(${scale})` });
}
const sizes = new ResizeObserver((list) => list.forEach(({ target }) => fit(target)));

const sections = made.headings.map(({ purpose, name }) => {
  const kinds = made.kinds.filter((k) => k.purpose === purpose);
  const id = `for-${purpose.replaceAll(" ", "-")}`;
  const cards = kinds.map((kind) => {
    const shot = make("div", { className: "shot", ariaHidden: "true" });
    shot.dataset.show = kind.show;
    near.observe(shot);
    sizes.observe(shot);
    return { kind, el: make("article", { className: "card" }, shot, make("a", { href: `#${kind.show}` }, make("b", {}, kind.name), kind.good)), said: plain([kind.name, kind.good, kind.ask, kind.words, name].join(" ")) };
  });
  const many = make("small", {}, t.kinds(kinds.length));
  const el = make("section", { id }, make("h2", {}, name, many), make("div", { className: "grid" }, ...cards.map((c) => c.el)));
  const link = make("a", { href: `#${id}` }, name);
  $("all").append(el);
  $("purposes").append(link);
  return { el, link, cards, many };
});
$("version").textContent = made.version;

/** Large and small letters, wide ones, ひらがな and カタカナ are the same to whoever searches. */
function plain(text) { return text.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96)); }
function search() {
  const words = plain($("search").value).split(/\s+/).filter(Boolean);
  let any = false;
  for (const { el, link, cards, many } of sections) {
    let n = 0;
    for (const card of cards) { const hit = words.every((w) => card.said.includes(w)); card.el.hidden = !hit; n += hit; }
    el.hidden = !n;
    link.classList.toggle("none", !n);
    many.textContent = t.kinds(n);
    any ||= n > 0;
  }
  $("nothing").hidden = any;
  where();
}
$("search").addEventListener("input", () => { search(); if ($("all").getBoundingClientRect().top < 0) scrollTo({ top: $("all").offsetTop - 110 }); });

/** Which purpose is being looked at, said in the row above. */
let current = null;
function where() {
  const now = sections.filter((s) => !s.el.hidden && s.el.getBoundingClientRect().top < 180).at(-1) ?? sections.find((s) => !s.el.hidden);
  if (now === current) return;
  current?.link.removeAttribute("aria-current");
  current = now ?? null;
  if (!now) return;
  now.link.setAttribute("aria-current", "true");
  const row = $("purposes");
  row.scrollTo({ left: now.link.offsetLeft - row.offsetLeft - 20, behavior: "smooth" });
}
let soon = 0;
addEventListener("scroll", () => { soon ||= requestAnimationFrame(() => { soon = 0; where(); }); }, { passive: true });

/* ---- One of them ---- */
const dialog = $("one");
let open = null;
/** Opened from the list, so that going back closes it. Whoever came by its link has no list behind them. */
let within = false;
const inSight = () => { const all = sections.flatMap((s) => s.cards).filter((c) => !c.el.hidden).map((c) => c.kind); return all.includes(open?.kind) ? all : made.kinds; };
/** As short lines as fit, the way somebody would write it. */
const written = (view) => `{\n${Object.entries(view).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 1).replace(/\n\s*/g, " ")}`).join(",\n")}\n}`;
function show(kind) {
  open?.one.end();
  $("name").textContent = kind.name;
  $("good").textContent = kind.good;
  $("ask").textContent = kind.ask;
  $("code").textContent = written(kind.view);
  $("takes").textContent = kind.takes.join(", ");
  document.querySelectorAll(".copy").forEach((b) => (b.textContent = ja ? "コピー" : "Copy"));
  const one = frame(kind, {
    height: (high) => (one.area.style.height = `${high}px`),
    opens(url) {
      $("place").querySelector(".leaves")?.remove();
      $("place").prepend(make("p", { className: "leaves", role: "status" }, t.leaves, /^https:/.test(url) ? make("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url) : url.replace(/^(tel|mailto):/, "")));
    },
  });
  open = { kind, one };
  $("place").replaceChildren(one.area);
  const all = inSight();
  const i = all.indexOf(kind);
  $("where").textContent = `${made.headings.find((g) => g.purpose === kind.purpose).name}  ${i + 1} / ${all.length}`;
  for (const [id, to] of [["before", all[i - 1]], ["after", all[i + 1]]]) { $(id).disabled = !to; $(id).onclick = () => to && location.replace(`#${to.show}`); }
  if (!dialog.open) { dialog.showModal(); document.documentElement.style.overflow = "hidden"; }
  dialog.querySelector(".in").scrollTop = 0;
}
function route() {
  const kind = kindOf.get(location.hash.slice(1));
  if (kind) return show(kind);
  within = false;
  if (dialog.open) dialog.close();
}
dialog.addEventListener("close", () => {
  open?.one.end();
  open = null;
  document.documentElement.style.overflow = "";
  if (!kindOf.has(location.hash.slice(1))) return;
  if (within) return history.back();
  try { history.replaceState(null, "", location.pathname + location.search); } catch { location.hash = ""; }
});
$("all").addEventListener("click", (e) => { if (e.target.closest(".card a")) within = true; });
$("close").onclick = () => dialog.close();
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener("keydown", (e) => { if (e.target.closest("pre,summary,input")) return; const to = { ArrowLeft: "before", ArrowRight: "after" }[e.key]; if (to) $(to).click(); });
addEventListener("hashchange", route);

for (const button of document.querySelectorAll(".wide button")) button.onclick = () => {
  for (const b of document.querySelectorAll(".wide button")) b.setAttribute("aria-pressed", String(b === button));
  const width = Number(button.dataset.w);
  $("place").style.width = width ? `${width}px` : "";
};
for (const button of document.querySelectorAll(".copy")) button.onclick = async () => {
  const from = $(button.dataset.of);
  try { await navigator.clipboard.writeText(from.textContent); button.textContent = t.copied; } catch { getSelection().selectAllChildren(from); button.textContent = t.select; }
};

where();
route();
