/**
 * Turns Markdown into HTML. Raw HTML does not pass; it comes out as text.
 * Text from a public form must never run a script when shown.
 */
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const safeUrl = (url: string) => (/^(https?:|mailto:|tel:|\/(?!\/)|#|\.\.?\/|[\w-]+(?:[./?#]|$))/i.test(url) && !/^(javascript|data|vbscript):/i.test(url) ? url : "#");

/** Escapes text and adds emphasis, keeping the markers (\u0001 number \u0002). */
const format = (text: string) =>
  escape(text)
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*(?=\S)([^*]*?\S)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/(?: {2,}|\\)?\n/g, "<br>\n");

function inline(source: string): string {
  // Searching a huge paragraph for emphasis would stall, so it stays plain.
  if (source.length > 20_000) return escape(source);
  const kept: string[] = [];
  const keep = (html: string) => `\u0001${kept.push(html) - 1}\u0002`;
  let text = source.replace(/[\u0001\u0002]/g, "");
  text = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code: string) => keep(`<code>${escape(code.trim())}</code>`));
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, (_, c: string) => keep(escape(c)));
  text = text.replace(/!\[([^\]]*)\]\(\s*([^\s()]+)\s*\)/g, (_, alt: string, url: string) =>
    keep(`<img src="${escape(safeUrl(url))}" alt="${escape(alt)}" loading="lazy">`));
  text = text.replace(/\[([^\]]+)\]\(\s*([^\s()]+(?:\([^\s()]*\)[^\s()]*)?)\s*\)/g, (_, label: string, url: string) =>
    keep(`<a href="${escape(safeUrl(url))}">${format(label)}</a>`));
  text = text.replace(/https?:\/\/[^\s<>"'）」、。\u0001]+/g, (url) => keep(`<a href="${escape(url)}">${escape(url)}</a>`));
  text = format(text);
  const restore = (t: string): string => t.replace(/\u0001(\d+)\u0002/g, (_, i: string) => restore(kept[Number(i)] ?? ""));
  return restore(text);
}

const ITEM = /^( *)([-*+]|\d{1,9}[.)]) +(.*)$/;

export function toHtml(source: string, depth = 0): string {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const out: string[] = [];
  let i = 0;
  const special = (line: string) => /^( {0,3}(#{1,6} |>|```|~~~)|( {0,3}([-*_])( *\4){2,} *$))/.test(line) || ITEM.test(line);
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^ {0,3}(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      out.push(`<pre><code${fence[2] ? ` class="language-${fence[2]}"` : ""}>${escape(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^ {0,3}(#{1,6}) +(.*?)(?: +#+)? *$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      i++;
      continue;
    }
    if (/^ {0,3}([-*_])( *\1){2,} *$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) body.push(lines[i++]!.replace(/^ {0,3}> ?/, ""));
      out.push(`<blockquote>${depth < 8 ? toHtml(body.join("\n"), depth + 1) : inline(body.join("\n"))}</blockquote>`);
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]!);
      const base = first[1]!.length;
      const items: string[][] = [];
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!);
        if (m && m[1]!.length <= base + 1 && /\d/.test(m[2]!) === ordered) items.push([m[3]!]);
        else if (items.length && /^ {2,}\S/.test(lines[i]!)) items.at(-1)!.push(lines[i]!.replace(new RegExp(`^ {1,${base + (ordered ? 3 : 2)}}`), ""));
        else break;
        i++;
      }
      const start = ordered && Number.parseInt(first[2]!, 10) !== 1 ? ` start="${Number.parseInt(first[2]!, 10)}"` : "";
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}${start}>${items.map((item) => {
        const nested = item.length > 1 && depth < 8 ? toHtml(item.slice(1).join("\n"), depth + 1) : "";
        const task = /^\[([ xX])\] +(?=\S)/.exec(item[0]!);
        const box = task ? `<input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> ` : "";
        return `<li>${box}${inline(item[0]!.slice(task?.[0].length ?? 0))}${nested}</li>`;
      }).join("")}</${tag}>`);
      continue;
    }
    if (line.includes("|") && /^ *\|?( *:?-+:? *\|)+ *:?-* *:?\|? *$/.test(lines[i + 1] ?? "")) {
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
      const head = cells(line);
      const body: string[] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) body.push(`<tr>${cells(lines[i]!).map((c) => `<td>${c}</td>`).join("")}</tr>`);
      out.push(`<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${body.join("")}</tbody></table>`);
      continue;
    }
    const body = [line];
    for (i++; i < lines.length && lines[i]!.trim() && !special(lines[i]!); i++) body.push(lines[i]!);
    out.push(`<p>${inline(body.join("\n").trim())}</p>`);
  }
  return out.join("\n");
}
