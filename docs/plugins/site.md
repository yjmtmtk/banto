# Plugin: site

Shows records on a website. There are three ways, all with the same marks in the HTML (`data-banto`, `{field}` and the rest below):

| | Where the page is | Who puts the data in | Good for |
|---|---|---|---|
| 1. [Pages of the workspace](#pages-of-the-workspace) | In the blueprint, at the workspace's URL | The workspace, before it answers | A site without anything else to run |
| 2. [banto.js](#on-a-site-you-already-have) | On any site, even plain files | The visitor's browser, after the page has opened | A list or a form on a site you already have |
| 3. [`/draw`](#on-a-site-with-a-server-of-its-own) | On a site with a server of its own, such as Astro on a Worker | The workspace, asked by that server before it answers | A site built with other tools that search engines should read in full |

With 1 and 3 search engines and link previews see the data. With 2 it appears a moment later. 2 and 3 go together on one page: lists through `/draw`, forms with `banto.js`.

## Pages of the workspace

Written in `plugins.site.pages` of the blueprint.

```json
"plugins": { "site": { "pages": {
"*": { "html": "<style>…</style><header>Site name</header><main>{content}</main>" },
"/": { "title": "News", "html": "<h1>News</h1><ul data-banto='news' data-limit='20'><template><li><time>{publishAt|date}</time> <a href='/news/{id}'>{title}</a></li></template><li data-empty>Nothing yet</li></ul>" },
"/news/{id}": { "of": "news", "title": "{title}", "description": "{body|excerpt}", "image": "{image|file}",
  "html": "<h1>{title}</h1><img data-if='image' src='{image|file}' alt=''><div data-html='body'></div>" },
"/contact": { "title": "Contact", "html": "<form data-banto-create='inquiries' data-done='Sent'><input name='name' required><button>Send</button><p data-message></p></form>" },
"/feed.xml": { "feed": "news", "title": "News", "item": "title", "body": "body", "date": "publishAt", "link": "/news/{id}" }
} } }
```

- **Only what the `public` role can read is shown.** If a page uses anything else, `plan` and `apply` say so in `notes`.
- `*` is the frame around every page. `{content}` is where the page goes, and `<style>` belongs here. Without a frame or styles you get a plain default look.
- `<html lang="…">` in the frame sets the language of dates and messages, and the region the form of dates: `en` gives Jan 12, `en-GB` 12 Jan. Without it, pages with Japanese kana count as Japanese and the rest as English.
- `/news/{id}` with `of` is the page of one record. Another field works too, such as `{slug}` (make it `unique`). When a record gets another `slug`, its earlier addresses lead to the new one by themselves (301), changes from before this page existed included. What it was called while visitors could not see it leads nowhere. A record that has the old value now goes first. Works for `text` fields.
- A list is `data-banto="collection"` with a `<template>` directly inside. Narrow it with `data-where` `data-sort` `data-limit`. On the page of one record, a condition can use its values, like `data-where="session == {id}"`. `data-id="?id"` is the record in `?id=` of the URL.
- **More of a long list**: `<a data-more>More</a>` inside the list, beside its `<template>`. In a table or a `<ul>`, put it in its own `<tr><td>` or `<li>`. It shows only while more follows, always after the records, and each press adds `data-limit` more. Not for lists inside lists.
- `{field}` goes in as text. `|date` `|day` (the day and month) `|datetime` `|time` `|number` `|file` (URL of the file) `|excerpt` (the first 120 characters) `|label` (what people call an option, from `labels` of a `select`) change its form. One step along a reference works, like `{session.title}`. Along several, as in `{makers.name}`, it gives them all with commas between. Markdown goes in with `data-html="field"`. `data-if="field"` removes the element when it is empty, `data-if="!field"` when it is not.
- **Several values in one record**: `data-each="field"` repeats its element for each of them, and `{item}` is the one. Pictures: `<img data-each="photos" src="{item|file}" alt="{name}">`. A price table from a `list`: `<table data-if="sizes"><tr data-each="sizes"><td>{item.size}</td><td>{item.price|number}</td></tr></table>`. Tags, a `ref` with `multiple`: `<a data-each="tags" href="/tag/{item.id}">{item.name}</a>`. Only the first: `{photos.0|file}`, also in `image` of a page.
- Times are shown by the clock of the workspace, wherever the visitor is.
- A finished page is sent to everyone for up to a minute, so many visitors at once are no trouble, and what you change or take down can still be seen that long. Look right after a change with `banto draw /news/opening`, which always shows the newest.
- A form is `data-banto-run="action"` or `data-banto-create="collection"`. The outcome appears in the element with `data-message`: the text in `data-done`, or the reason it was refused. When the action waits for a person (`ask`), nothing is saved yet, and `data-asked` is shown instead, such as "We will confirm by email".
- Link previews (OGP), canonical, `/sitemap.xml` and `/robots.txt` come by themselves. Keep a page out with `"noindex": true`. `/404` is the page for what is not found.
- Send pictures with `upload` (a form takes files too: `<input type="file" name="photo">`, if `public` has `upload`) and use `/files/<id>`. Visitors only see files used in pages or in published text.
- Scripts on pages run isolated from the workspace. `localStorage` and cookies do not work.
- To change one page, read just that one: `blueprint` with `path: "plugins.site.pages./news"`. A page with `"ask": true` asks a person the next time it changes.

## On a site you already have

Any HTML, anywhere, can load `banto.js` and use the same lists and forms. `"plugins": { "site": {} }` is enough. Here the browser draws them. What `{session.title}` or `{item.name}` reads along a reference has to be named: `data-expand="session,tags"`. A list inside a list asks the workspace once more for each record around it, so keep the outer one short, or use `/draw`.

```html
<ul data-banto="news" data-limit="5">
  <template><li><time>{publishAt|date}</time> <a href="news.html?id={id}">{title}</a></li></template>
</ul>

<form data-banto-run="book" data-done="We have your booking.">
  <input type="hidden" name="session" value="…">
  <input name="name" required> <input name="seats" type="number" required>
  <button>Book</button> <p data-message></p>
</form>

<script src="https://your-workspace.example/banto.js" defer></script>
```

When an action has an `answer`, `<output data-answer="state"></output>` inside the form shows that part of it. Boxes that share a `name`, or a `<select multiple>`, send one field with several values.

Before such a page goes live, pass its HTML to `check` (or `banto check @page.html`), with `of` when the page is about one record of a collection. It names collections, fields and conditions that do not exist, what visitors may not see, and forms that would be refused. `check` is only for other sites: the workspace and its own pages are checked by `plan` and `apply`.

## On a site with a server of its own

The server sends its finished HTML to the workspace and gets it back with the data in. One request does it for all lists on the page, in any language, and nothing has to be installed. `"plugins": { "site": {} }` is enough.

- `POST /draw` with the HTML as the body, for a page with lists. An address like `/draw?id=…` serves `data-id="?id"`.
- `POST /draw/news/slug/opening` for a page about one record: the one of `news` whose `slug` is `opening`. `id` works in place of a field. Now `{title}` works anywhere in the page, in `<title>` and `<meta>` too. Visitors see no such record: 404.
- `data-more` works too. The link is the same page with `?more=…`, so pass the query on, as below. With `banto.js` on the page the records are added in place, without it the next ones open as a page.
- When a record had this value before and has another now, the 404 comes with `Banto-Moved: new-value`, ready to go into an address. Send the visitor there with a 301.
- Everything without a mark comes back as it was sent. It shows only what `public` may read, so it needs no key. Links to files get the workspace's address in front. Up to 2 MB.
- To see what comes back while you build: `banto draw @page.html`, or `banto draw @page.html news/slug/opening`. Nothing has to be running.
- When a list gets no answer, the whole request is refused and says why, so that a page never says "nothing here" by mistake: 429 when visitors have asked for a lot at once, 422 when the page asks for something wrong or for what visitors may not see.

With pages built by Astro or the like, as files of a Worker:

```js
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const slug = /^\/news\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    const page = await env.ASSETS.fetch(new URL(slug ? "/news/record" : url.pathname, url));
    if (!page.ok || !page.headers.get("Content-Type")?.startsWith("text/html")) return page;
    const html = await page.text();
    const drawn = await env.BANTO.fetch(`https://your-workspace.example/draw${slug ? `/news/slug/${slug}` : ""}${url.search}`, { method: "POST", body: html }).catch(() => null);
    if (slug && drawn?.status === 404) {
      const now = drawn.headers.get("Banto-Moved");
      return now ? Response.redirect(new URL(`/news/${now}`, url), 301) : new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return new Response(drawn?.ok ? await drawn.text() : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" } });
  },
};
```

- Here `/news/record` is one built page with the marks in it, used for every record of `news`.
- If the workspace is in the same Cloudflare account, bind it as a service (`"services": [{ "binding": "BANTO", "service": "banto" }]`, with the name of its Worker), as above. A plain `fetch` to another Worker of the same zone is refused by Cloudflare (error 1042). Anywhere else, use `fetch`.
- With static files, set `run_worker_first`, or the Worker is not asked for them.
- When the workspace does not answer, the page goes out as it was built. With `banto.js` on it, the browser then draws the lists.
- `/draw` itself is answered anew each time. For a site many people visit at once, let Cloudflare keep the finished pages: `"cache": { "enabled": true }` in the settings of that Worker. It then goes by `Cache-Control`, so give every answer one, and `no-store` to whatever is not the same for everyone.
- `Cache-Control` decides how soon a change shows. Do not pass on the `ETag` of the file: the file stays the same when the data changes.

## Protecting a form

Whatever `public` may create, anyone may send, from anywhere, up to 30 a minute from one address. For most inquiry forms that is enough. When you make one, mention in a sentence that a check against bots can be added, and leave it at that unless the person wants it.

For such a check (Cloudflare Turnstile, hCaptcha and the like), or to take a form from one place only, a small server of the site stands in between, such as a Worker:

1. A role that may only create these records, with only the fields of the form: `"contact_form": { "can": { "inquiries": { "create": { "fields": ["name", "text"] } } }, "limit": "30/minute" }`. All visitors now come with one key, so this limit counts them together.
2. A member with this role and `"kind": "agent"`, and a key for it (`issue_key`). A person approves it, sees the key once and enters it as a secret of that server themselves. It never goes into a page.
3. **Take the right to create these records from `public`.** Otherwise the way around stays open, and the check protects nothing. The same goes for a widget on the page that no server asks about.
4. The form sends to that server. It asks the service whether the token is genuine, and only then calls `POST /api/create` here with the key. See [REST](../rest.md).

Put this form on a page of that server or of another site. Pages of this plugin run isolated, and the widget of such a service may not work there. `data-banto-create` is not for it, since it sends straight to the workspace.
