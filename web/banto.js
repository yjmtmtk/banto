/*
 * A small script that puts Banto on any website.
 *
 *   <ul data-banto="news" data-limit="5">
 *     <template><li><a href="news.html?id={id}">{title}</a> <time>{publishAt|date}</time></li></template>
 *     <p data-empty>No news yet</p>
 *   </ul>
 *   <article data-banto="news" data-id="?id"><template><h1>{title}</h1><div data-html="body"></div></template></article>
 *   <form data-banto-run="book">…<p data-message></p></form>
 *   <script src="https://your-workspace.example/banto.js" defer></script>
 */
(() => {
  "use strict";
  const words = /^ja\b/i.test(document.documentElement.lang || navigator.language)
    ? ["送信しています…", "受け付けました。", "送信できませんでした。もう一度お試しください。", "受け取りました。担当者が確認してから決まります。"]
    : ["Sending…", "Received. Thank you.", "It could not be sent. Please try again.", "Received. It is settled once someone here has confirmed it."];
  // In a preview the script comes from under the link, and so does the data.
  const base = document.currentScript.src.replace(/\/banto\.js([?#].*)?$/, "");
  const at = (record, path) => path.split(".").reduce((v, k) => (v == null ? v : v[k]), record);

  function show(value, style) {
    if (value === null || value === undefined) return "";
    if (style === "date" || style === "datetime") {
      const date = new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? value + "T00:00:00" : value);
      return date.toLocaleString(document.documentElement.lang || undefined, style === "date" ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" });
    }
    if (style === "time") return new Date(value).toLocaleTimeString(document.documentElement.lang || undefined, { timeStyle: "short" });
    if (style === "excerpt") {
      const doc = new DOMParser().parseFromString(String(value), "text/html");
      const plain = [...doc.body.textContent.replace(/\s+/g, " ").trim()];
      return plain.length > 120 ? plain.slice(0, 120).join("") + "…" : plain.join("");
    }
    if (style === "file") return base + "/files/" + encodeURIComponent(value);
    if (style === "number") return Number(value).toLocaleString();
    return String(value);
  }
  // Values go in only as text or attribute values, never as HTML.
  const fill = (text, record, encode) => text.replace(/\{([\w.]+)(?:\|(\w+))?\}/g, (_, path, style) => {
    const v = show(at(record, path), style);
    return encode && style !== "file" ? encodeURIComponent(v) : v;
  });
  function stamp(template, record, safe) {
    const node = template.content.cloneNode(true);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    const drop = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) { n.data = fill(n.data, record); continue; }
      if (n.dataset.if !== undefined && !at(record, n.dataset.if)) drop.push(n);
      for (const a of [...n.attributes]) {
        if (!a.value.includes("{") || /^(on|srcdoc$)/i.test(a.name)) continue;
        const link = /^(href|src|action|srcset|formaction|poster)$/i.test(a.name);
        // A link that is only a value, like {url}, is used as it is, but only http(s) and relative addresses.
        const whole = link && /^\{[^{}]+\}$/.test(a.value);
        let v = fill(a.value, record, link && !whole);
        if (whole && !/^(https?:\/\/|\/|\.|#|[\w-]+(\/|\.|$))/i.test(v)) v = "#";
        n.setAttribute(a.name, v);
      }
    }
    // Only fields that Banto says it made from Markdown go in as HTML.
    node.querySelectorAll("[data-html]").forEach((n) => {
      const name = n.dataset.html;
      if (safe.includes(name)) n.innerHTML = record[name] || "";
      else n.textContent = show(at(record, name));
    });
    drop.forEach((n) => n.remove());
    return node;
  }

  async function call(op, input) {
    const res = await fetch(`${base}/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": document.documentElement.lang || navigator.language }, body: JSON.stringify(input) });
    const body = await res.json();
    if (body.error) throw Object.assign(new Error(body.error.message), body.error);
    return body;
  }

  async function list(el) {
    const template = el.querySelector(":scope > template");
    if (!template) return;
    const { banto: collection, id, where, sort, limit, expand } = el.dataset;
    const more = { html: true, ...(expand ? { expand: expand.split(",") } : {}) };
    el.setAttribute("aria-busy", "true");
    try {
      let records, safe = [];
      if (id !== undefined) {
        const value = id.startsWith("?") ? new URLSearchParams(location.search).get(id.slice(1)) : id;
        const found = value ? await call("get", { collection, id: value, ...more }) : null;
        records = found ? [found.record] : [];
        safe = found?.html || [];
      } else {
        const found = await call("find", { collection, ...more, ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...(limit ? { limit: Number(limit) } : {}) });
        records = found.records;
        safe = found.html;
      }
      el.querySelectorAll(":scope > [data-empty]").forEach((n) => (n.hidden = records.length > 0));
      records.forEach((r) => el.append(stamp(template, r, safe)));
      el.dispatchEvent(new CustomEvent("banto:ready", { bubbles: true, detail: { records } }));
    } catch (e) {
      el.dispatchEvent(new CustomEvent("banto:error", { bubbles: true, detail: e }));
      if (e.code !== "not_found") console.error("banto:", e.message, e.hint || "");
    }
    el.removeAttribute("aria-busy");
  }

  // include send.js
  function form(el) {
    const message = el.querySelector("[data-message]");
    const say = (text, state) => { el.dataset.state = state; if (message) message.textContent = text; };
    let request = crypto.randomUUID();
    const sent = new WeakMap();
    el.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (el.dataset.state === "sending") return;
      say(words[0], "sending");
      // What the last try answered is not the answer to this one.
      el.querySelectorAll("[data-answer]").forEach((n) => (n.textContent = ""));
      const data = {};
      const files = [];
      // Boxes that share a name, and lists that take several, are one field with several values. Nothing ticked is an empty one.
      const several = new Set([...el.elements].filter((i) => i.name && (i.type === "select-multiple" || (i.type === "checkbox" && el.querySelectorAll(`input[type=checkbox][name="${CSS.escape(i.name)}"]`).length > 1))).map((i) => i.name));
      for (const name of several) data[name] = [];
      for (const [name, value] of new FormData(el, event.submitter)) {
        const type = el.elements[name]?.type;
        if (value instanceof File && value.size) files.push([name, value, el.elements[name]?.multiple]);
        if (typeof value !== "string" || value === "") continue;
        if (several.has(name)) { data[name].push(value); continue; }
        data[name] = type === "number" || type === "range" ? Number(value) : type === "checkbox" && value === "on" ? true : value;
      }
      try {
        for (const [name, file, many] of files) {
          // A second try after a mistake elsewhere in the form does not send the file again.
          const { id } = sent.get(file) || (await sendFile(base, file));
          sent.set(file, { id });
          data[name] = many ? [...(data[name] || []), id] : id;
        }
        const input = el.dataset.bantoRun ? [el.dataset.bantoRun, data] : ["create", { collection: el.dataset.bantoCreate, data }];
        const result = await call(input[0], { ...input[1], requestId: request });
        // Pressing again after a lost connection does not send twice. Once it has arrived, the next is a new one.
        request = crypto.randomUUID();
        // Where a person has to agree first, nothing has happened yet.
        if (result.asked) say(el.dataset.asked || words[3], "asked");
        else say(el.dataset.done || words[1], "done");
        el.reset();
        // What an action answers, such as the state of a repair.
        el.querySelectorAll("[data-answer]").forEach((n) => (n.textContent = show(at(result.answer || {}, n.dataset.answer))));
        el.dispatchEvent(new CustomEvent("banto:done", { bubbles: true, detail: result }));
      } catch (e) {
        if (e.code) request = crypto.randomUUID();
        say(e.code ? e.text ?? e.message : words[2], "error");
        el.dispatchEvent(new CustomEvent("banto:error", { bubbles: true, detail: e }));
      }
    });
  }

  const run = () => {
    document.querySelectorAll("[data-banto]").forEach(list);
    document.querySelectorAll("form[data-banto-run], form[data-banto-create]").forEach(form);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
