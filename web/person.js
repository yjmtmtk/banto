/*
 * The small pages a person opens: one confirmation, registering a device, connecting an AI, sending files.
 * Data only ever goes in as text. No HTML is made from strings, so tags inside the data do nothing.
 */
import { open as openRequest, post, prove } from "./confirm.js";

// include draw.js
const show = (...children) => main.replaceChildren(...children.flat(4).filter(Boolean));
/** Opened from the home screen there is no button of the browser to go back with. So every page but the first has one, whatever it shows. */
const fromList = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches || new URLSearchParams(location.search).get("next") === "/notify";
if (fromList && location.pathname + location.search !== "/notify") main.before(h("a.back", { href: "/notify" }, t("waitsTitle")));
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const base64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const able = () => !!(window.PublicKeyCredential && navigator.credentials);
/** Errors of the browser say nothing a person can use. Each becomes what to do next. */
const excuse = (e) => (!able() && typeof e.code !== "string" ? t("joinNoBrowser") : e.name === "NotAllowedError" || e.name === "AbortError" ? t("notProven") : e instanceof DOMException ? t("joinBlocked") : e.message);
/** For browsers inside other apps, which often cannot do it: the same page somewhere else. */
const elsewhere = (title, link = location.href) => [h("p.bad", { role: "alert" }, title), h("p", {}, t("joinElsewhere")), h("div.row", {}, copier(link, t("copyLink")))];
const copier = (text, label) => {
  const button = h("button.go", { onclick: async () => { await navigator.clipboard.writeText(text); button.textContent = t("copied"); } }, label);
  return button;
};

/* ---- One confirmation ---- */
async function ask() {
  const request = await openRequest(location.href);
  const back = () => fromList && h("div.row", {}, h("a.button.go", { href: "/notify" }, t("waitsBack")));
  const join = () => h("a.button", { href: `/join?next=${encodeURIComponent(location.pathname)}` }, t("register"));
  draw();

  function draw(problem) {
    const v = request.view;
    const workspace = [h("p.workspace", {}, v.workspace), v.trial && h("p.trial", {}, v.trial)];
    // What became of it is the news now.
    if (v.state !== "waiting") return show(workspace, h(["done", "running", "planned"].includes(v.state) ? "div.mark.yes" : "div.mark"), h("h1", {}, t(`done_${v.state}`)), h("p", {}, v.title), v.problem && h("p.bad", {}, v.problem), secret(v.result),
      h("div.foot", {}, back() || h("p.sub", {}, t("close"))));

    const note = h("input.note", { placeholder: t("note"), ariaLabel: t("note") });
    const act = (how) => async () => {
      for (const b of main.querySelectorAll("button")) b.disabled = true;
      try {
        await request[how]({ note: note.value });
        draw();
      } catch (e) { draw(e); }
    };
    show(workspace, h("h1", {}, v.title),
      v.key.length > 0 && h("dl.key", {}, v.key.map(figure)),
      // What somebody says stands apart from what the workspace knows.
      h("div.said", {}, h("p.sub", {}, v.from), v.reason && h("p.reason", {}, v.reason)),
      v.sections.map((s) => (s.rows.length > 0 || s.note || s.title) && h("section", {}, s.title && h("h2", {}, s.title), h("dl", {}, s.rows.map(pair)), s.note && h("p.sub", {}, s.note))),
      v.stamps.length > 0 && h("p.sub.stamps", {}, t("stamps", { fields: v.stamps.map((r) => r.label).join(t("comma")) })),
      h("div.foot", {}, v.hidden ? h("p", {}, t("hidden")) : note,
        // Offered only when it is likely to help: nothing is registered here yet, or the check did not work.
        !v.open && !able() ? elsewhere(t("joinNoBrowser")) : !v.registered ? [h("p", {}, t("registerFirst")), h("div.row", {}, h("a.button.go", { href: join().href }, t("register")))] : [
          !v.open && h("p.sub.after", {}, t("willProve")),
          v.session && !v.hidden && h("p.sub.after", {}, t("willOpen", { time: v.session })),
          h("p.bad", { role: "alert" }, problem && excuse(problem)),
          v.hidden
            ? h("div.row", {}, h("button.go", { onclick: act("reveal") }, t("reveal")))
            : h("div.row", {}, h("button", { onclick: act("decline") }, t("decline")), h("button.go", { onclick: act("approve") }, t("approve"))),
          problem && ["NotAllowedError", "unauthorized"].includes(problem.code || problem.name) && h("div.row", {}, join()),
        ]));
  }
}
const pair = (r) => [
  h(r.code ? "dt.wide" : "dt", {}, r.label),
  h(r.code ? "dd.wide" : "dd", {}, r.before !== null && h("del", {}, r.before), r.after !== null && h("ins", {}, r.after), r.code && h("small", {}, t("asWritten", { code: r.code }))),
];

/** The value that decides, large. Its unit stands back, so that the number is what is read first. */
const figure = (r) => {
  const cut = (text) => { const [, number, unit] = /^([\d.,\s-]*\d)( \S.*)$/.exec(text ?? "") ?? []; return number ? [number, h("span.unit", {}, unit)] : text; };
  return [h("dt", {}, r.label), h("dd", {}, r.before !== null && h("del", {}, r.before), r.after !== null && h("ins", {}, cut(r.after)))];
};

/** A key or an invitation, shown only to the person who approved it. */
function secret(result) {
  if (result?.people) return h("section", {}, h("p", {}, t("secretLinks")), result.people.map((p) => h("section", {}, h("h2", {}, p.name || p.member), h("code", {}, p.url), h("div.row", {}, copier(p.url, t("copy"))))));
  const body = result?.url || result?.key;
  return body && h("section", {}, h("p", {}, t(result.url ? "secretLink" : "secretKey")), h("code", {}, body), h("div.row", {}, copier(body, t("copy"))));
}

/* ---- Registering a device ---- */
async function join() {
  const next = new URLSearchParams(location.search).get("next");
  const goesOn = /^\/((trial\/)?ask\/[\w-]+|notify)$/.test(next || "");
  let key = location.hash.slice(1);
  history.replaceState(null, "", location.pathname + location.search);
  const field = h("input", { type: "password", autocomplete: "off", placeholder: "obnt_…" });
  const bad = h("p.bad", { role: "alert" });
  const enter = () => show(h("h1", {}, t("joinTitle")), h("p", {}, t("joinKey")), h("label", {}, t("joinKeyLabel"), field), bad,
    h("div.row", {}, h("button.go", { onclick: () => { key = field.value.trim(); bad.textContent = ""; open(true); } }, t("register"))));
  const here = () => `${location.origin}/join${location.search}${/^obnt_/.test(key) && field.value === "" ? `#${key}` : ""}`;
  async function open(go) {
    const usable = await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
    if (!able()) return show(h("h1", {}, t("joinTitle")), elsewhere(t("joinNoBrowser"), here()));
    let who;
    try { who = await post("/join", { key }); } catch (e) {
      // The link is used up, but what it led to may still be waiting.
      if (goesOn && field.value === "") return location.assign(next);
      bad.textContent = e.message;
      return enter();
    }
    const wrong = h("div", {});
    const button = h("button.go", { onclick: register }, t("joinButton"));
    show(h("p.workspace", {}, who.workspace), h("h1", {}, t("joinFor", { name: who.name })), h("p", {}, t(usable === false ? "joinNoSensor" : "joinNotYet")), h("div.foot", {}, wrong, h("div.row", {}, button)));
    if (go) await register();
    async function register() {
      const started = Date.now();
      button.disabled = true;
      wrong.replaceChildren();
      try {
        const c = await navigator.credentials.create({ publicKey: {
          challenge: new TextEncoder().encode(who.challenge), rp: { id: location.hostname, name: who.workspace },
          user: { id: bytes(who.user), name: who.name, displayName: who.name },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
          authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" }, attestation: "none", timeout: 120000,
        } });
        const r = c.response;
        const kept = await post("/join", { key, passkey: { id: c.id, apart: c.authenticatorAttachment === "cross-platform", clientData: base64(r.clientDataJSON), authData: base64(r.getAuthenticatorData()), publicKey: base64(r.getPublicKey()) } });
        if (goesOn) return location.assign(next);
        done(who, kept);
      } catch (e) {
        button.disabled = false;
        // Refused before a check could appear: the browser did not allow it, the person did not cancel.
        if (e.name === "NotAllowedError" && Date.now() - started < 1000) { if (!go) wrong.replaceChildren(...usable === false ? [h("p.bad", { role: "alert" }, t("joinNoLock"))] : elsewhere(t("joinBlocked"), here())); go = false; }
        else wrong.replaceChildren(h("p.bad", { role: "alert" }, e.name === "NotAllowedError" || e.name === "AbortError" ? t("joinRetry")
          : e.name === "InvalidStateError" ? t("error_joinedAlready")
          : e.name === "NotSupportedError" || e.name === "ConstraintError" ? t("joinNoLock")
          : e instanceof DOMException ? t("joinBlocked") : e.message || t("joinFailed")));
        who = await post("/join", { key }).catch(() => who);
      }
    }
  }
  function second(challenge) {
    const place = h("div", {});
    const make = h("button", { onclick: async () => {
      try {
        const { url } = await post("/join", { another: true, passkey: await prove(challenge) });
        place.replaceChildren(h("p", {}, t("secondLink")), h("code", {}, url), h("div.row", {}, copier(url, t("copy"))));
      } catch (e) { place.append(h("p.bad", { role: "alert" }, excuse(e))); make.disabled = true; }
    } }, t("secondMake"));
    place.append(h("div.row", {}, make));
    return h("details", {}, h("summary", {}, t("second")), h("p", {}, t("secondNote")), place);
  }
  function done(who, kept) {
    const mcp = `${location.origin}/mcp`;
    const copy = copier(mcp, t("copy"));
    const tried = h("p.sub", { role: "status" });
    const test = h("button", { onclick: async () => { try { await prove("test"); tried.textContent = t("tryOk"); } catch (e) { tried.textContent = excuse(e); } } }, t("tryIt"));
    show(h("p.workspace", {}, who.workspace), h("div.mark.yes"), h("h1", {}, t("joined")),
      h("p", {}, t("joinedNote")),
      h("p", {}, t("joinedNotices")), h("div.row", {}, h("a.button.go", { href: "/notify" }, t("waitsPage"))),
      h("div.row", {}, test), tried,
      h("section", {}, h("h2", {}, t("joinNext")), h("p", {}, t("joinNextNote")), h("code", {}, mcp), h("div.row", {}, copy)),
      kept.another && second(kept.another));
  }
  key ? open() : enter();
}


/* ---- Sending files with a link from the AI ---- */
// include send.js
async function upload() {
  const key = location.hash.slice(1);
  const res = await fetch("/api/uploads", { headers: { Authorization: `Bearer ${key}` } });
  const { workspace, error } = await res.json();
  if (error) throw new Error(error.code === "unauthorized" ? t("error_linkEnded") : error.text ?? error.message);
  const list = h("ul", { role: "status" });
  const end = h("p.done", {});
  const input = h("input", { type: "file", multiple: true, onchange: send });
  input.style.display = "none";
  const button = h("button.go", { onclick: () => input.click() }, t("uploadChoose"));
  show(h("p.workspace", {}, workspace), h("h1", {}, t("uploadTitle")), h("p.sub", {}, t("uploadKeep")), list, h("div.foot", {}, end, input, h("div.row", {}, button)));
  async function send() {
    const files = [...input.files].map((file) => ({ file, line: h("li", {}, t("uploadWaiting", { name: file.name })) }));
    input.value = "";
    if (!files.length) return;
    button.disabled = true;
    end.textContent = "";
    list.append(...files.map((f) => f.line));
    let failed = false;
    for (const { file, line } of files) {
      const { name } = file;
      try {
        line.textContent = t("uploadSending", { name, percent: 0 });
        await sendFile("", file, key, (part) => (line.textContent = t("uploadSending", { name, percent: Math.floor(part * 100) })));
        line.textContent = t("uploadDone", { name });
      } catch (e) { failed = true; line.textContent = t("uploadFailed", { name, reason: e.message }); }
    }
    button.disabled = false;
    if (!failed) end.textContent = t("uploadAll");
  }
}

/* ---- What waits for this person, and notices on this device ---- */
async function notify() {
  const id = new URLSearchParams(location.search).get("id");
  const device = localStorage.getItem("obanto-device");
  const say = (body) => post("/notify", { ...(device ? { device } : {}), ...body });
  const bad = h("p.bad", { role: "alert" });
  const head = (v, title) => [h("p.workspace", {}, v.workspace), h("h1", {}, title)];
  const button = (label, run, main) => {
    const b = h(main ? "button.go" : "button", { onclick: async () => {
      b.disabled = true;
      bad.textContent = "";
      try { await run(); } catch (e) { bad.textContent = excuse(e); }
      b.disabled = false;
    } }, label);
    return h("div.row", {}, b);
  };
  const foot = (...what) => h("div.foot", {}, bad, button(...what));

  if (id) {
    const draw = (v) => v.notice
      ? show(head(v, v.notice.title), v.notice.asks
        ? v.notice.text.split("\n").map((line, i) => (v.notice.asks[i] ? h("div.row", {}, h("a.button", { href: `/ask/${v.notice.asks[i]}` }, line || t("noticeOpen"))) : h("p", {}, line)))
        : v.notice.text && h("p.text", {}, v.notice.text), h("p.sub", {}, v.notice.time))
      : show(head(v, t("noticeTitle")), h("p", {}, t("noticeLocked")), foot(t("noticeOpen"), async () => {
        try { draw(await say({ id, passkey: await prove(v.challenge) })); } catch (e) { v = await say({ id }); throw e; }
      }, true));
    return draw(await say({ id }));
  }

  /** The requests this person may decide. Whoever has not shown here lately who they are does that first. */
  const waiting = (v) => {
    const place = h("div", {});
    const wrong = h("p.bad", { role: "alert" });
    const press = (label, run) => {
      const b = h("button", { onclick: async () => {
        b.disabled = true;
        wrong.textContent = "";
        try { fill(await run()); } catch (e) { wrong.textContent = excuse(e); }
        b.disabled = false;
      } }, label);
      return b;
    };
    const out = press(t("waitsLeave"), () => post("/notify", { leave: true }));
    const enter = async () => {
      try { return await post("/notify", { enter: true, passkey: await prove(v.enter) }); } catch (e) {
        v = await post("/notify", {}).catch(() => v);
        throw e;
      }
    };
    const fill = (now) => {
      v = now;
      out.hidden = !v.waits;
      place.replaceChildren(...(v.waits
        ? [v.waits.length ? h("nav", {}, v.waits.map((w) => h("a", { href: w.url }, h("b", {}, w.what), h("small", {}, w.from)))) : h("p", {}, t("waitsNone")), wrong]
        : [h("p", {}, t("waitsProve", { days: v.days })), wrong, h("div.row", {}, press(t("waitsOpen"), enter))]));
    };
    fill(v);
    // New ones may have come while the page was out of sight.
    document.addEventListener("visibilitychange", async () => { if (!document.hidden && v.waits) fill(await post("/notify", {}).catch(() => v)); });
    return [place, out];
  };
  /** What waits stands first. Below it, at the thumb, the notices of this device, and the way out. */
  const both = (v, notices, ...more) => {
    const [place, out] = waiting(v);
    const foot = h("div.foot", {}, notices, bad, ...more);
    const row = foot.querySelector(":scope > .row:last-child") ?? foot.appendChild(h("div.row"));
    row.prepend(out);
    show(head(v, t("waitsTitle")), place, foot);
  };
  const about = (title, text) => [h("h2", {}, title), h("p.sub", {}, text)];

  const registration = await navigator.serviceWorker?.register("/notify.js", { scope: "/notify" }).catch(() => null);
  const manager = registration?.pushManager ?? window.pushManager;
  const current = await manager?.getSubscription().catch(() => null);
  const v = await say(device && current ? { subscription: current } : {});
  if (v.on && current) return on(v);
  // Here from an earlier time, but the browser forgot it: start again.
  const fresh = v.on ? await post("/notify", {}) : v;
  if (!v.registered) return show(head(v, t("waitsTitle")), h("p", {}, t("registerFirst")), h("div.foot", {}, h("div.row", {}, h("a.button.go", { href: "/join?next=/notify" }, t("register")))));
  const phone = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (!manager) return both(fresh, phone ? [about(t("noticeTitle"), t("noticeHome")), h("ol", {}, ["noticeHome1", "noticeHome2", "noticeHome3"].map((k) => h("li", {}, t(k))))] : about(t("noticeTitle"), t("noticeNoBrowser")));
  let { challenge, key } = fresh;
  let subscription = null;
  both(fresh, about(t("noticeTitle"), t("noticeWhat")), button(t("noticeOn"), async () => {
    if (!subscription) {
      // The browser asks for permission only right after the tap, so this comes first.
      try {
        const old = await manager.getSubscription();
        subscription = old ?? (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }));
      } catch (e) { throw new Error(t(window.Notification?.permission === "denied" || e.name === "NotAllowedError" ? "noticeDenied" : "noticeNoBrowser")); }
    }
    let kept;
    try { kept = await post("/notify", { subscription, passkey: await prove(challenge) }); } catch (e) {
      ({ challenge } = await post("/notify", {}));
      throw e;
    }
    localStorage.setItem("obanto-device", kept.device);
    location.reload();
  }, true));

  function on(v) {
    both(v, about(t("noticeIsOn"), t("noticeIsOnNote")), button(t("noticeOff"), async () => {
      await say({ off: true });
      await current.unsubscribe();
      localStorage.removeItem("obanto-device");
      show(head(v, t("noticeIsOff")), h("p.sub", {}, t("close")));
    }));
  }
}

/* ---- Connecting an AI: the server made the form, this only adds the passkey ---- */
function connect() {
  const form = main.querySelector("form");
  const button = main.querySelector("[data-prove]");
  if (!button) return;
  button.disabled = false;
  button.addEventListener("click", async () => {
    try {
      form.elements.passkey.value = JSON.stringify(await prove(button.dataset.prove));
      form.elements.decision.value = "yes";
      form.submit();
    } catch (e) { main.querySelector("[role=alert]").textContent = excuse(e); }
  });
}

const page = { ask, join, connect, upload, notify }[document.body.dataset.page];
Promise.resolve(page?.()).catch((e) => show(h("h1", {}, t("cannotOpen")), h("p", {}, e.message)));
