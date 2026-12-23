/*
 * Runs in the frame of one shortcut, in an origin of its own. It gives the page an AI made the few things it can do,
 * all by asking the dashboard around it. Nothing else leads out of here.
 */
addEventListener("message", (first) => {
  const [port, presses] = first.ports;
  if (first.source !== parent || !presses) return;
  const { html, me, lang, data } = first.data;
  // The policy of the page closes the network, but no browser counts calls between devices to it.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Object.defineProperty(window, name, { value: undefined });
  const waiting = new Map();
  let last = 0;
  let now = data;
  let draw = null;
  // That the person pressed something here goes a way of its own. The page shares everything with this script once it runs, and any
  // event hands it the port it came through. Nothing ever comes back through this one, so there is no event to take it from.
  const pressed = presses.postMessage.bind(presses, 1);
  const ask = (what, extra = []) => new Promise((yes, no) => { waiting.set(++last, { yes, no }); port.postMessage({ n: last, ...what }, extra); });
  const tell = (e) => port.postMessage({ wrong: String(e?.message ?? e).slice(0, 300) });
  const redraw = async () => { try { await draw?.(now); } catch (e) { tell(e); } };
  port.onmessage = ({ data: m }) => {
    if (m.data) return (now = m.data), redraw();
    const { yes, no } = waiting.get(m.n) ?? {};
    waiting.delete(m.n);
    if (m.error) no?.(Object.assign(new Error(m.error.message), m.error));
    else yes?.(m.value);
  };
  window.banto = Object.freeze({
    me, lang,
    /** Calls draw with the data now, and again whenever it may have changed. */
    show: (fn) => { draw = fn; return redraw(); },
    load: (name, input = {}) => ask({ load: name, input }),
    do: (name, input = {}) => ask({ do: name, input }),
    send: (file) => ask({ send: file }),
    file: (id) => ask({ file: String(id) }),
    open: (url) => ask({ open: String(url) }),
  });
  const style = `:root{color-scheme:light dark;--ink:#1c2126;--dim:#626a72;--line:#d4d8d3;--back:#f3f5f1;--main:#1c3557;--on-main:#fff;--alert:#bf3a20;--good:#2c7a4b}
@media(prefers-color-scheme:dark){:root{--ink:#e8eae7;--dim:#9ba4ad;--line:#343b43;--back:#242a31;--main:#3d6fae;--alert:#f0826a;--good:#6fc795}}
*{box-sizing:border-box}html{background:transparent}body{margin:0;padding:2px 16px 16px;color:var(--ink);font:16px/1.6 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;overflow-wrap:anywhere}
button,input,select,textarea{font:inherit;color:inherit;min-height:44px;border:1px solid var(--line);border-radius:10px;background:none;padding:8px 12px;max-width:100%}input[type=checkbox],input[type=radio]{min-height:0;width:20px;height:20px}
button{cursor:pointer}button.main{background:var(--main);border-color:var(--main);color:var(--on-main);font-weight:650}button:disabled{opacity:.5}:focus-visible{outline:3px solid var(--main);outline-offset:2px}
table{width:100%;border-collapse:collapse}td,th{padding:8px 4px;border-bottom:1px solid var(--line);text-align:left}img{max-width:100%}a{color:inherit}.dim{color:var(--dim);font-size:14px}.big{font-size:32px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums}.bad{color:var(--alert)}.good{color:var(--good)}`;
  // Not within this message: while it is handled, the page could read it from window.event, with everything that came along.
  setTimeout(() => {
    document.open();
    // Opening the document drops the listeners of the window, so what has to hear them comes after.
    document.write(`<!doctype html><html lang="${lang.replace(/[^\w-]/g, "")}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style>`);
    for (const kind of ["pointerup", "keydown", "drop"]) addEventListener(kind, (e) => { if (e.isTrusted) pressed(); }, true);
    addEventListener("error", (e) => tell(e.error ?? e.message));
    addEventListener("unhandledrejection", (e) => tell(e.reason));
    // A link leads out of the frame, so the dashboard asks the person first.
    addEventListener("click", (e) => {
      const link = e.target.closest?.("a[href]");
      if (!link || link.getAttribute("href").startsWith("#")) return;
      e.preventDefault();
      window.banto.open(link.href).catch(() => {});
    });
    addEventListener("submit", (e) => e.preventDefault());
    document.write(html);
    document.close();
    const size = () => port.postMessage({ height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
    new ResizeObserver(size).observe(document.documentElement);
    size();
  });
}, { once: true });
parent.postMessage("ready", "*");
