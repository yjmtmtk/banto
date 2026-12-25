/*
 * Runs in the frame of one shortcut, in an origin of its own. It gives the page an AI made the few things it can do,
 * all by asking the dashboard around it. Nothing else leads out of here.
 */
addEventListener("message", (first) => {
  const [port, presses] = first.ports;
  if (first.source !== parent || !presses) return;
  const { html, me, lang, look, data } = first.data;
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
  const wear = (now) => { for (const [name, value] of Object.entries(now)) document.documentElement.style.setProperty(name, value); };
  port.onmessage = ({ data: m }) => {
    if (m.look) return wear(m.look);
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
  // Colors and scale come from the page around it (STYLE in src/person.ts), text follows the reader's device here too.
  const style = `:root{--t:calc(1rem*var(--scale))}
@supports(-webkit-touch-callout:default){html{font:-apple-system-body}}
*{box-sizing:border-box}html{background:transparent}body{margin:0;padding:2px var(--t) var(--t);color:var(--ink);font:var(--t)/1.6 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;overflow-wrap:anywhere;word-break:auto-phrase;-webkit-text-size-adjust:100%;text-size-adjust:100%}
button,input,select,textarea{font:inherit;color:inherit;min-height:max(44px,calc(var(--t)*2.75));border:1px solid color-mix(in srgb,var(--ink) 45%,transparent);border-radius:11px;background:none;padding:.5em .75em;max-width:100%}input,select,textarea{font-size:max(16px,var(--t))}input[type=checkbox],input[type=radio]{min-height:0;width:1.25em;height:1.25em}
button{cursor:pointer;font-weight:600;border:0;background:color-mix(in srgb,var(--ink) 9%,transparent)}button.main{background:var(--main);color:var(--on-main)}button:disabled{opacity:.5}:focus-visible{outline:3px solid var(--main);outline-offset:2px}
table{width:100%;border-collapse:collapse}td,th{padding:.6em .25em;border-bottom:1px solid var(--line);text-align:left}img{max-width:100%}a{color:inherit}.dim{color:var(--dim);font-size:.875em}.big{font-size:2.25em;font-weight:700;line-height:1.2;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.bad{color:var(--alert)}.good{color:var(--good)}`;
  // Not within this message: while it is handled, the page could read it from window.event, with everything that came along.
  setTimeout(() => {
    document.open();
    // Opening the document drops the listeners of the window, so what has to hear them comes after.
    document.write(`<!doctype html><html lang="${lang.replace(/[^\w-]/g, "")}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="text-scale" content="scale"><style>${style}</style>`);
    wear(look);
    for (const kind of ["pointerup", "keydown", "drop"]) addEventListener(kind, (e) => { if (e.isTrusted) pressed(); }, true);
    // Browsers call it an error when something is measured again a frame later. Nothing is wrong then.
    addEventListener("error", (e) => /^ResizeObserver loop/.test(e.message) || tell(e.error ?? e.message));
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
