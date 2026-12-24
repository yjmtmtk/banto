/*
 * A small script that puts Banto on any website.
 *
 *   <ul data-banto="news" data-limit="5">
 *     <template><li><a href="news.html?id={id}">{title}</a> <time>{publishAt|date}</time></li></template>
 *     <p data-empty>No news yet</p>
 *     <a data-more>More</a>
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
  // Of several, a step leads to that of each.
  const step = (v, k) => v === null || typeof v !== "object" ? undefined : Object.hasOwn(v, k) ? v[k]
    : Array.isArray(v) && !/^\d+$/.test(k) ? v.map((one) => step(one, k)).filter((one) => one !== null && one !== undefined) : undefined;
  const at = (record, path) => path.split(".").reduce(step, record);
  // Within data-each="photos", {item.size} is the size of one of the photos.
  const within = (path, each) => (each !== undefined && /^item(\.|$)/.test(path) ? each + path.slice(4) : path).replace(/^(\w+)\.\d+(?=\.|$)/, "$1");

  function show(value, style, words = {}, zone = undefined) {
    if (value === null || value === undefined) return "";
    if (style === "label") return [value].flat().map((v) => (Object.hasOwn(words, v) ? words[v] : show(v))).join(", ");
    if (style === "date" || style === "day" || style === "datetime" || style === "time") {
      // A time is meant by the clock of the workspace, wherever the visitor is. A day is the same day everywhere.
      const date = new Date(value);
      if (isNaN(date)) return String(value);
      const form = style === "time" ? { timeStyle: "short" } : style === "day" ? { day: "numeric", month: "short" } : style === "date" ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" };
      return date.toLocaleString(document.documentElement.lang || undefined, { ...form, timeZone: /^\d{4}-\d\d-\d\d$/.test(value) ? "UTC" : zone });
    }
    if (style === "excerpt") {
      const doc = new DOMParser().parseFromString(String(value), "text/html");
      const plain = [...doc.body.textContent.replace(/\s+/g, " ").trim()];
      return plain.length > 120 ? plain.slice(0, 120).join("") + "…" : plain.join("");
    }
    if (style === "file") return base + "/files/" + encodeURIComponent(value);
    if (style === "number") return Number(value).toLocaleString(document.documentElement.lang || undefined);
    return Array.isArray(value) ? value.join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  // Values go in only as text or attribute values, never as HTML.
  const fill = (text, c, encode) => text.replace(/\{([A-Za-z]\w*(?:\.\w+)*)(?:\|(\w+))?\}/g, (_, path, style) => {
    const v = show(at(c.record, path), style, c.labels[within(path, c.each)], c.zone);
    return encode && style !== "file" ? encodeURIComponent(v) : v;
  });
  // Values go into a condition as text or numbers, whatever is in them.
  const literal = (v) => typeof v === "number" || typeof v === "boolean" ? String(v) : v === null || v === undefined ? "null" : `'${String(v).replace(/[\\']/g, "\\$&")}'`;
  const ask = (text, c) => text.replace(/(['"]?)\{([A-Za-z]\w*(?:\.\w+)*)(?:\|\w+)?\}\1/g, (_, q, path) => literal(at(c.record, path)));
  // c is what the marks inside stand for: the record, which fields are HTML, the words of options, and what {item} is one of.
  function draw(parent, c) {
    for (const n of [...parent.childNodes]) {
      if (n.nodeType === Node.TEXT_NODE) n.data = fill(n.data, c);
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const each = n.dataset?.each;
      if (!each) { element(n, c); continue; }
      n.removeAttribute("data-each");
      for (const item of [at(c.record, each) ?? []].flat()) {
        const one = n.cloneNode(true);
        n.before(one);
        element(one, { ...c, record: { ...c.record, item }, each: within(each, c.each), safe: c.safe.filter((name) => name !== "item") });
      }
      n.remove();
    }
  }
  function element(n, c) {
    const condition = n.dataset?.if;
    if (condition) {
      const value = at(c.record, condition.replace(/^!/, ""));
      if (condition.startsWith("!") === (Array.isArray(value) ? value.length > 0 : !!value)) return n.remove();
    }
    for (const a of [...n.attributes]) {
      if (!a.value.includes("{") || /^(on|srcdoc$)/i.test(a.name)) continue;
      if (/^data-where$/i.test(a.name)) { a.value = ask(a.value, c); continue; }
      const link = /^(href|src|action|srcset|formaction|poster)$/i.test(a.name);
      // A link that is only a value, like {url}, is used as it is, but only http(s) and relative addresses.
      const whole = link && /^\{[^{}]+\}$/.test(a.value);
      let v = fill(a.value, c, link && !whole);
      if (whole && !/^(https?:\/\/|\/|\.|#|[\w-]+(\/|\.|$))/i.test(v)) v = "#";
      n.setAttribute(a.name, v);
    }
    const name = n.dataset?.html;
    if (!name) draw(n, c);
    // Only fields that Banto says it made from Markdown go in as HTML. Pictures in it are in the workspace, not on this site.
    else if (c.safe.includes(name)) n.innerHTML = String(c.record[name] ?? "").replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${base}/`);
    else n.textContent = show(at(c.record, name));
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
    // What shows the link to more, such as a row of a table around it, comes after the records.
    const link = [...el.querySelectorAll("a[data-more]")].find((a) => a.closest("[data-banto]") === el);
    const last = link && part(el, link);
    last?.remove();
    return load();

    async function load(cursor) {
      el.setAttribute("aria-busy", "true");
      try {
        let records, next, safe = [], labels = {}, zone;
        if (id !== undefined) {
          const value = id.startsWith("?") ? new URLSearchParams(location.search).get(id.slice(1)) : id;
          const found = value ? await call("get", { collection, id: value, ...more }) : null;
          records = found ? [found.record] : [];
          safe = found?.html || [];
          labels = found?.labels || {};
          zone = found?.zone;
        } else {
          const found = await call("find", { collection, ...more, ...(where ? { where } : {}), ...(sort ? { sort } : {}), ...(limit ? { limit: Number(limit) } : {}), ...(cursor ? { cursor } : {}) });
          next = found.next;
          records = found.records;
          safe = found.html;
          labels = found.labels || {};
          zone = found.zone;
        }
        el.querySelectorAll(":scope > [data-empty]").forEach((n) => (n.hidden = !!cursor || records.length > 0));
        last?.remove();
        for (const record of records) {
          const node = template.content.cloneNode(true);
          draw(node, { record, safe, labels, zone });
          const nodes = [...node.childNodes];
          el.append(node);
          nodes.forEach(start);
        }
        if (last && next) {
          link.setAttribute("href", "#");
          link.onclick = (event) => { event.preventDefault(); if (!el.hasAttribute("aria-busy")) load(next); };
          el.append(last);
        }
        el.dispatchEvent(new CustomEvent("banto:ready", { bubbles: true, detail: { records } }));
      } catch (e) {
        el.dispatchEvent(new CustomEvent("banto:error", { bubbles: true, detail: e }));
        if (e.code !== "not_found") console.error("banto:", e.message, e.hint || "");
      }
      el.removeAttribute("aria-busy");
    }
  }
  // The child of the list that holds the link.
  const part = (el, n) => { while (n.parentNode !== el) n = n.parentNode; return n; };

  // A list the server has drawn goes on with the same page, further on. What it has there after the mark takes the place of the link.
  const mark = (el) => [...el.childNodes].findIndex((n) => n.nodeType === Node.COMMENT_NODE && n.data === "records");
  document.addEventListener("click", async (event) => {
    const link = event.target.closest?.("[data-list] a[data-more]");
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const el = link.closest("[data-list]");
    event.preventDefault();
    if (el.hasAttribute("aria-busy")) return;
    el.setAttribute("aria-busy", "true");
    try {
      const res = await fetch(link.href);
      const there = res.ok && new DOMParser().parseFromString(await res.text(), "text/html").querySelector(`[data-list="${CSS.escape(el.dataset.list)}"]`);
      if (!there || mark(there) < 0) throw new Error();
      const nodes = [...there.childNodes].slice(mark(there) + 1);
      part(el, link).replaceWith(...nodes);
      nodes.forEach(start);
      el.dispatchEvent(new CustomEvent("banto:more", { bubbles: true }));
    } catch {
      location.href = link.href;
    }
    el.removeAttribute("aria-busy");
  });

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
        if (result.change && result.state === "waiting") say(el.dataset.asked || words[3], "asked");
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

  // Lists and forms begin to work here, those of the page and those that come in with a record. What stands in a <template> waits for its record.
  function start(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches("form[data-banto-run], form[data-banto-create]")) form(node);
    [...node.children].forEach(start);
    if (node.matches("[data-banto]:not(form)")) list(node);
  }
  const run = () => start(document.documentElement);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
