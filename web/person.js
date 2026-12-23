/*
 * 人が決めるときにだけ開く、3 つの小さなページ（承認、端末の登録、AI の接続）で使う。
 * データは必ず文字として入れる。文字列から HTML を作らないので、中のタグは動かない。
 */
(() => {
  "use strict";
  const main = document.querySelector("main");
  const h = (tag, props, ...children) => {
    const [name, ...classes] = tag.split(".");
    const el = document.createElement(name);
    if (classes.length) el.className = classes.join(" ");
    for (const [k, v] of Object.entries(props || {})) if (v !== null && v !== undefined && v !== false) k.startsWith("on") ? el.addEventListener(k.slice(2), v) : (el[k] = v);
    el.append(...children.flat(4).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
    return el;
  };
  const show = (...children) => main.replaceChildren(...children.flat(4).filter(Boolean));
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  async function post(path, body) {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const answer = await res.json();
    if (answer.error) throw Object.assign(new Error(answer.error.message), answer.error);
    return answer;
  }

  /** Face ID や指紋で、本人が応じたことを示す署名を作る。 */
  async function prove(challenge) {
    const c = await navigator.credentials.get({ publicKey: { challenge: new TextEncoder().encode(challenge), rpId: location.hostname, userVerification: "required", timeout: 120000 } });
    return { id: c.id, clientData: text(c.response.clientDataJSON), authData: text(c.response.authenticatorData), signature: text(c.response.signature) };
  }
  const excuse = (e) => e.name === "NotAllowedError" ? "本人の確認ができませんでした。この端末をまだ登録していなければ、下から登録してください。" : e.message;

  /* ---- 承認 ---- */
  async function ask() {
    const path = location.pathname;
    let slip = await post(path, {});
    draw();
    function draw(notice) {
      const zone = slip.shop.timezone;
      const time = (iso) => new Intl.DateTimeFormat("ja-JP", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
      const head = [h("p.shop", {}, slip.shop.name), h("h1", {}, slip.title)];
      if (slip.state !== "waiting") {
        const word = { approved: "認めました。実行済みです。", declined: "断りました。何も変えていません。", failed: "実行できませんでした。何も変えていません。" }[slip.state];
        return show(head, h("p.done", {}, word), slip.problem && h("p", {}, slip.problem), secret(slip.result), h("p.sub", {}, "このページは閉じてかまいません。"));
      }
      const bad = h("p.bad", { role: "alert" }, notice);
      const note = h("input", { placeholder: "ひとこと（任意）", ariaLabel: "ひとこと" });
      const act = (answer) => async () => {
        const buttons = main.querySelectorAll("button");
        buttons.forEach((b) => (b.disabled = true));
        bad.textContent = "";
        try {
          const passkey = await prove(slip.challenges[answer]);
          slip = { ...slip, ...(await post(path, { answer, passkey, ...(note.value ? { note: note.value } : {}) })) };
          draw();
        } catch (e) {
          // 使い終わった目印と、変わったかもしれない中身を、読み直す。
          const seen = slip.full;
          const fresh = await post(path, {}).catch(() => null);
          if (fresh) slip = seen && fresh.state === "waiting" ? { ...slip, challenges: fresh.challenges } : fresh;
          draw(excuse(e));
        }
      };
      show(head,
        h("p.sub", {}, `${slip.by.name}${slip.by.kind === "agent" ? "（AI）" : ""} から、${time(slip.at)}`),
        slip.reason && h("p.reason", {}, slip.reason),
        slip.changes.map((c) => change(c, slip, time)),
        slip.hidden ? h("p", {}, "ほかに、頼んだ側には見せていない内容があります。") : note,
        slip.session && !slip.hidden && h("p.sub", {}, `認めると、この AI からの確認には、このあと ${slip.session}、会話の中だけで答えられます。`),
        bad,
        slip.hidden
          ? h("div.row", {}, h("button.go", { onclick: act("view") }, "本人の確認をして、すべて見る"))
          : h("div.row", {}, h("button", { onclick: act("decline") }, "断る"), h("button.go", { onclick: act("approve") }, "認める")),
        h("p.sub.end", {}, h("a", { href: `/join?next=${encodeURIComponent(path)}` }, "この端末を登録する")));
    }
  }

  function value(field, v, slip, time) {
    if (v === null || v === undefined || v === "") return "なし";
    if (Array.isArray(v)) return v.map((x) => value(field, x, slip, time)).join("、") || "なし";
    if (typeof v === "boolean") return v ? "はい" : "いいえ";
    if (typeof v === "number") return v.toLocaleString("ja-JP");
    if (typeof v === "object") return Object.values(v).map((x) => value(null, x, slip, time)).join(" / ");
    if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) return time(v);
    return field?.labels?.[v] || slip.names?.[v] || String(v);
  }
  /** 2 つの JSON の、違うところだけを、いちばん細かい単位で並べる。 */
  function leaves(a, b, path = "") {
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const map = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!map(a) || !map(b)) return [[path, a, b]];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => leaves(a[k], b[k], path ? `${path}.${k}` : k));
  }
  const raw = (v) => (v === null || v === undefined ? "なし" : v === true ? "許す" : v === false ? "許さない" : v === "ask" ? "人に聞く" : typeof v === "object" ? JSON.stringify(v, null, 1) : String(v));
  const pair = (name, before, after) => [h("dt", {}, name), h("dd", {}, before !== null && h("del", {}, before), after !== null && h("ins", {}, after))];

  /** 設計図の場所を、店の言葉で。名前だけでは紛らわしい付け方もできるので、元の名前も必ず添える。 */
  const PARTS = { collections: "台帳", actions: "操作", roles: "役割", hooks: "外への通知", jobs: "定期実行" };
  const TERMS = { ask: "人に確かめる条件", faceId: "毎回、端末で本人を確かめる", label: "表示名", description: "説明", url: "送り先", on: "きっかけ", when: "条件", limit: "回数の上限", approve: "認められる伺い", journal: "帳簿を見る", upload: "ファイルを送る" };
  const KINDS = { add: "足す", change: "変える", remove: "消す" };
  function part(x) {
    const [section, ...name] = x.path.split(".");
    const label = x.before?.label ?? x.after?.label;
    return `${PARTS[section] ?? section}${label ? `「${label}」` : ""}（${name.join(".")}）を${KINDS[x.kind]}`;
  }

  function change(c, slip, time) {
    if (c.changes) return c.changes.filter((x) => x.careful).map((x) => h("section", {}, h("h2", {}, part(x)), h("dl", {}, leaves(x.before, x.after).map(([path, a, b]) => pair(TERMS[path] ?? (path || "全体"), raw(a), raw(b))))))
      .concat(c.changes.some((x) => !x.careful) ? h("p.sub", {}, `ほかに、元に戻せる変更が ${c.changes.filter((x) => !x.careful).length} 件`) : []);
    if (c.collection) {
      const def = slip.words[c.collection] || { label: c.collection, fields: {} };
      const names = Object.keys(c.after || c.before || {}).filter((n) => (c.before && c.after) || (c.after || c.before)[n] !== null);
      return h("section", {}, h("h2", {}, `${def.label}${c.title ? `「${c.title}」` : ""}を${{ create: "作る", update: "変える", delete: "消す" }[c.kind]}`),
        h("dl", {}, names.map((n) => {
          const f = def.fields[n];
          const is = (side) => value(f, side[n], slip, time);
          return pair(f?.label || n, c.before && !(c.after && c.before[n] === null) ? is(c.before) : null, c.after ? is(c.after) : null);
        })));
    }
    const m = c.member;
    if (m?.id) return h("section", {}, h("dl", {}, pair("名前", null, `${m.name}（${m.id}）`), pair("役割", null, m.role), pair("種類", null, m.kind === "agent" ? "AI・プログラム" : "人"), m.disabled && pair("状態", null, "停止する")));
    if (c.invited) return h("section", {}, h("dl", {}, pair("招く人", null, c.name), pair("役割", null, c.role)), h("p.sub", {}, "認めると、その人に渡すリンクが、このページに出ます。"));
    if (c.issuedKey) return h("section", {}, h("dl", {}, pair("誰の鍵", null, String(m))), h("p.sub", {}, "認めると、鍵がこのページに 1 度だけ出ます。"));
    if (c.revokedKey) return h("section", {}, h("dl", {}, pair("誰の鍵", String(m), "使えなくする")));
    if (c.purged) return h("section", {}, h("p", {}, `${c.purged} を、帳簿の中身も含めて消します。元には戻せません。`));
    return h("pre", {}, JSON.stringify(c, null, 1));
  }

  /** 認めた人にだけ見せる、鍵や招待のリンク。 */
  function secret(result) {
    const body = result?.url || result?.key;
    if (!body) return null;
    const copy = h("button.go", { onclick: async () => { await navigator.clipboard.writeText(body); copy.textContent = "コピーしました"; } }, "コピーする");
    return h("section", {}, h("p", {}, result.url ? "このリンクを、本人にだけ渡してください。3 日のうちに 1 度だけ使えます。" : "この鍵が見えるのは、いまだけです。"), h("code", {}, body), h("div.row", {}, copy));
  }

  /* ---- 端末の登録 ---- */
  async function join() {
    const next = new URLSearchParams(location.search).get("next");
    let key = location.hash.slice(1);
    history.replaceState(null, "", location.pathname + location.search);
    const field = h("input", { type: "password", autocomplete: "off", placeholder: "bnt_…" });
    const bad = h("p.bad", { role: "alert" });
    const enter = () => show(h("h1", {}, "この端末を登録する"), h("p", {}, "持ち主の鍵を入れてください。1 度だけです。続けて、Face ID や指紋の確認が出ます。"), h("label", {}, "鍵", field), bad,
      h("div.row", {}, h("button.go", { onclick: () => { key = field.value.trim(); bad.textContent = ""; open(true); } }, "登録する")));
    /** アプリの中のブラウザでは、Face ID を使えないことがある。行き止まりにせず、開き直す場所を渡す。 */
    const elsewhere = (title) => {
      const link = `${location.origin}/join${location.search}${/^bnt_/.test(key) && field.value === "" ? `#${key}` : ""}`;
      const copy = h("button.go", { onclick: async () => { await navigator.clipboard.writeText(link); copy.textContent = "コピーしました"; } }, "リンクをコピー");
      return [h("p.bad", { role: "alert" }, title), h("p", {}, "アプリの中で開いたページでは、使えないことがあります。リンクをコピーして、Safari か Chrome で開き直してください。"), h("div.row", {}, copy)];
    };
    async function open(go) {
      const usable = await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
      if (!window.PublicKeyCredential) return show(h("h1", {}, "この端末を登録する"), elsewhere("このブラウザでは、Face ID や指紋を使えません。"));
      let who;
      try { who = await post("/join", { key }); } catch (e) { bad.textContent = e.message; return enter(); }
      const wrong = h("div", {});
      const button = h("button.go", { onclick: register }, "Face ID や指紋で登録する");
      show(h("p.shop", {}, who.shop), h("h1", {}, `${who.name} さんの端末を登録する`), h("p", {}, "まだ登録は終わっていません。下のボタンを押すと、Face ID や指紋の確認が出ます。"),
        usable === false && h("p.sub", {}, "この端末では、Face ID や指紋が見つかりません。設定で入れると使えます。"), wrong, h("div.row", {}, button));
      if (go) await register();
      async function register() {
        const started = Date.now();
        button.disabled = true;
        wrong.replaceChildren();
        try {
          const c = await navigator.credentials.create({ publicKey: {
            challenge: new TextEncoder().encode(who.challenge), rp: { id: location.hostname, name: who.shop },
            user: { id: bytes(who.user), name: who.name, displayName: who.name },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
            authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" }, attestation: "none", timeout: 120000,
          } });
          const r = c.response;
          await post("/join", { key, passkey: { id: c.id, clientData: text(r.clientDataJSON), authData: text(r.getAuthenticatorData()), publicKey: text(r.getPublicKey()) } });
          if (/^\/ask\/[\w-]+$/.test(next || "")) return location.assign(next);
          done(who);
        } catch (e) {
          button.disabled = false;
          // 確認の画面が出ないまま断られたときは、人がやめたのではなく、ブラウザが使わせていない。
          if (e.name === "NotAllowedError" && Date.now() - started < 1000) { if (!go) wrong.replaceChildren(...elsewhere("Face ID や指紋の確認を出せませんでした。")); go = false; }
          else wrong.replaceChildren(h("p.bad", { role: "alert" }, e.name === "NotAllowedError" ? "登録は、まだ終わっていません。もう一度押すと、やり直せます。" : e.message || "登録できませんでした。"));
          who = await post("/join", { key }).catch(() => who);
        }
      }
    }
    function done(who) {
      const mcp = `${location.origin}/mcp`;
      const copy = h("button.go", { onclick: async () => { await navigator.clipboard.writeText(mcp); copy.textContent = "コピーしました"; } }, "コピーする");
      const tried = h("p.sub", { role: "status" });
      const test = h("button", { onclick: async () => { try { await prove("test"); tried.textContent = "使えています。"; } catch (e) { tried.textContent = excuse(e); } } }, "Face ID を試す");
      show(h("p.shop", {}, who.shop), h("h1", {}, "登録できました。この端末の準備は終わりです"),
        h("p", {}, "Face ID や指紋は、ふだんは出ません。出るのは、AI をつなぐときと、AI が出した確認のリンクに答えるときだけです。"),
        h("div.row", {}, test), tried,
        h("section", {}, h("h2", {}, "次は、AI をつなぐ"), h("p", {}, "claude.ai などのコネクタに、この URL を追加します。"), h("code", {}, mcp), h("div.row", {}, copy)));
    }
    key ? open() : enter();
  }

  /* ---- AI の接続（サーバーが作ったフォームに、本人の確認を足すだけ） ---- */
  function connect() {
    const form = main.querySelector("form");
    const button = main.querySelector("[data-prove]");
    button?.addEventListener("click", async () => {
      try {
        form.elements.passkey.value = JSON.stringify(await prove(button.dataset.prove));
        form.elements.decision.value = "yes";
        form.submit();
      } catch (e) { main.querySelector("[role=alert]").textContent = excuse(e); }
    });
  }

  const page = { ask, join, connect }[document.body.dataset.page];
  Promise.resolve(page?.()).catch((e) => show(h("h1", {}, "開けません"), h("p", {}, e.message)));
})();
