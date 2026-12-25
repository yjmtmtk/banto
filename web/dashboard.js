/*
 * The dashboard: the frame around the shortcuts. It draws nothing of its own but their titles.
 * What a card asks for is passed on as it is. Whether the card may have it is decided in the workspace.
 */
import { post, prove } from "./confirm.js";

// include draw.js
const trying = new URLSearchParams(location.search).get("try");
/** The one card whose link was opened. It stands alone, and nothing else is read. */
const only = trying ? null : new URLSearchParams(location.search).get("card");
const say = async (body) => {
  try { return await post("/dashboard", { ...(trying ? { try: trying } : {}), ...(only ? { only } : {}), ...body }); } catch (e) { throw e.code ? e : new Error(t("dashboardOffline")); }
};
const cards = new Map();
/** How the page looks right now, for the cards: whoever installed Banto decides that for the whole page, in one place. */
const look = () => {
  const now = getComputedStyle(document.documentElement);
  const colors = { ink: "ink", dim: "dim", line: "line", back: "fill", card: "paper", main: "main", "on-main": "on-main", alert: "alert", good: "good", scale: "scale" };
  return { "color-scheme": now.colorScheme, ...Object.fromEntries(Object.entries(colors).map(([name, from]) => [`--${name}`, now.getPropertyValue(`--${from}`)])) };
};
let waits = null;

// include send.js

/** One thing over the page, which only the dashboard can show. */
function sheet(title, text, link, label) {
  const box = h("dialog", { onclose: () => box.remove() }, h("h2", {}, title), h("p", {}, text),
    h("div.row", {}, h("button", { onclick: () => box.close() }, t("dashboardClose")), link && h("a.button.go", { href: link, ...(/^\/ask\//.test(link) ? {} : { target: "_blank", rel: "noopener noreferrer" }), onclick: () => box.close() }, label)));
  document.body.append(box);
  box.showModal();
}

function frame({ id, title, shared, wide, pictures, html, data, more, problem }, me) {
  const area = h("iframe", { title });
  area.sandbox.add("allow-scripts", "allow-forms");
  const wrong = h("p.bad", { role: "status" });
  const card = { trouble: (reason) => (wrong.textContent = reason ? t("dashboardBroken", { reason }) : ""), fresh: () => {} };
  card.trouble(problem);
  const { port1: port, port2 } = new MessageChannel();
  // It comes another way than what the card asks for, so it may arrive a moment later.
  const { port1: presses, port2: presses2 } = new MessageChannel();
  const touched = new Promise((yes) => { presses.onmessage = () => yes(true); });
  const untouched = () => new Promise((no) => { setTimeout(no, 300, false); });
  const withMore = (d, m) => ({ ...d, more: m });
  addEventListener("message", function ready(e) {
    if (e.source !== area.contentWindow || e.data !== "ready") return;
    removeEventListener("message", ready);
    area.contentWindow.postMessage({ html, me, lang: document.documentElement.lang, look: look(), data: withMore(data, more) }, "*", [port2, presses2]);
  });
  card.look = (now) => port.postMessage({ look: now });
  card.fresh = (d, m) => read(d) && port.postMessage({ data: withMore(d, m) });
  port.onmessage = async ({ data: m }) => {
    if (m.height) return (area.style.height = `${Math.min(Math.max(m.height, 20), only ? 20_000 : 4000)}px`);
    if (m.wrong) return card.trouble(m.wrong);
    if (!m.n) return;
    try { port.postMessage({ n: m.n, value: await answer(m) }); } catch (e) { port.postMessage({ n: m.n, error: { message: e.message, code: e.code } }); }
  };
  // The files a card may show are those in what it read, and those sent with it.
  const files = new Set();
  const read = (v) => { if (typeof v === "string") { if (v.startsWith("file_")) files.add(v); } else if (v && typeof v === "object") Object.values(v).forEach(read); return v; };
  read(data);
  async function answer(m) {
    if (typeof m.load === "string") return read((await say({ card: id, load: m.load, input: m.input })).rows);
    if (typeof m.file === "string") {
      if (!files.has(m.file)) throw new Error("banto.file shows the files in what the card read");
      return (await say({ card: id, file: m.file })).url;
    }
    // Nothing is written by a card that nobody has touched yet.
    if ((m.send || typeof m.do === "string") && !(await Promise.race([touched, untouched()]))) throw new Error("banto.do and banto.send work once the person has pressed something in the card");
    if (m.send instanceof Blob) {
      const { key } = await say({ card: id, send: true });
      return read((await sendFile("", m.send, key)).id);
    }
    if (typeof m.open === "string") {
      const to = URL.canParse(m.open) ? new URL(m.open) : null;
      if (!to || !["https:", "http:", "tel:", "mailto:"].includes(to.protocol)) throw new Error("Only https, tel and mailto links open");
      return sheet(t("dashboardLeave"), to.href, to.href, t("dashboardOpen"));
    }
    if (typeof m.do === "string") {
      const { result, asked } = await say({ card: id, do: m.do, input: m.input });
      if (asked) sheet(t("dashboardAsked"), t(asked.yours ? "dashboardAskedYou" : "dashboardAskedOther"), asked.yours && asked.url, t("dashboardDecide"));
      if (!trying) setTimeout(refresh);
      return result;
    }
    throw new Error("Unknown");
  }
  cards.set(id, card);
  area.src = `/dashboard/card${pictures ? "?pictures" : ""}`;
  return h(wide || only ? "article.wide" : "article", {}, h("header", {}, h("h2", {}, title), shared && !trying && h("small", {}, t("dashboardShared"))), wrong, area);
}

const waiting = (list) => (list.length ? [h("h2", {}, t("dashboardWaits")), ...list.map((w) => h("a", { href: w.url }, h("b", {}, w.what), h("small", {}, w.from)))] : []);

/** New data for the cards as they stand, so that what someone is typing stays. */
let busy = false;
let again = false;
async function refresh() {
  if (busy) return void (again = true);
  busy = true;
  try {
    const v = await say({ fresh: true });
    if (v.challenge) return location.reload();
    // One was added or taken away: start over.
    if (v.cards.length !== cards.size || v.cards.some((c) => !cards.has(c.id))) return location.reload();
    for (const c of v.cards) { cards.get(c.id).trouble(c.problem); cards.get(c.id).fresh(c.data, c.more); }
    waits?.replaceChildren(...waiting(v.waits));
  } catch { /* Next time. What a person does themself says so when it fails. */ } finally {
    busy = false;
    if (again) { again = false; refresh(); }
  }
}

function draw(v) {
  if (v.challenge) return enter(v);
  document.body.classList.add("board");
  if (only) document.title = v.cards[0].title;
  waits = h("nav", {}, waiting(v.waits));
  const notices = !trying && !only && !localStorage.getItem("banto-device") && h("a.button", { href: "/notify?next=/dashboard" }, t("dashboardNotices"));
  main.replaceChildren(...[
    h("header", {}, h("div", {}, h("h1", {}, v.workspace), h("p.sub", {}, v.name)),
      trying ? h("a.button", { href: `/ask/${encodeURIComponent(trying)}?next=/dashboard` }, t("dashboardBack")) : only ? h("a.button", { href: "/dashboard" }, t("toDashboard")) : notices),
    trying && h("p.trying", { role: "status" }, t("dashboardTry")),
    waits,
    v.cards.length ? h("div.cards", {}, v.cards.map((c) => frame(c, { name: v.name }))) : h("p.none", {}, t("dashboardEmpty")),
    !trying && !only && h("footer", {}, h("button", { onclick: async () => { await say({ off: true }); location.reload(); } }, t("dashboardOff"))),
  ].filter(Boolean));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { for (const card of cards.values()) card.look?.(look()); });
  if (trying) return;
  document.addEventListener("visibilitychange", () => document.hidden || refresh());
  setInterval(() => document.hidden || refresh(), 60_000);
}

function enter(v) {
  if (!v.registered) return main.replaceChildren(h("p.workspace", {}, v.workspace), h("h1", {}, t("dashboardTitle")), h("p", {}, t("registerFirst")), h("div.foot", {}, h("div.row", {}, h("a.button.go", { href: `/join?next=${encodeURIComponent(only ? `/dashboard?card=${only}` : "/dashboard")}` }, t("register")))));
  const bad = h("p.bad", { role: "alert" });
  const go = h("button.go", { onclick: async () => {
    go.disabled = true;
    bad.textContent = "";
    try { return draw(await say({ passkey: await prove(v.challenge) })); } catch (e) {
      bad.textContent = !window.PublicKeyCredential ? t("joinNoBrowser") : e.name === "NotAllowedError" || e.name === "AbortError" ? t("notProven") : e.message;
      v = await say({}).catch(() => v);
    }
    go.disabled = false;
  } }, t("dashboardOpen"));
  main.replaceChildren(h("p.workspace", {}, v.workspace), h("h1", {}, t("dashboardTitle")), h("p", {}, t("dashboardProve", { days: v.days })), h("div.foot", {}, bad, h("div.row", {}, go)));
}

say({}).then(draw).catch((e) => main.replaceChildren(h("h1", {}, t("cannotOpen")), h("p", {}, e.message)));
