# Plugin: site

Serves the pages in `plugins.site.pages` of the blueprint at the workspace's URL. The HTML is drawn on the server, so search engines and link previews see it.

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
- `<html lang="…">` in the frame sets the language of dates and messages. Without it, pages with Japanese kana count as Japanese and the rest as English.
- `/news/{id}` with `of` is the page of one record. Another field works too, such as `{slug}` (make it `unique`).
- A list is `data-banto="collection"` with a `<template>` directly inside. Narrow it with `data-where` `data-sort` `data-limit`. On the page of one record, a condition can use its values, like `data-where="session == {id}"`. `data-id="?id"` is the record in `?id=` of the URL.
- `{field}` goes in as text. `|date` `|datetime` `|time` `|number` `|file` (URL of the file) `|excerpt` (the first 120 characters) change its form. One step along a reference works, like `{session.title}`. Markdown goes in with `data-html="field"`. `data-if="field"` removes the element when it is empty.
- A form is `data-banto-run="action"` or `data-banto-create="collection"`. The outcome appears in the element with `data-message`: the text in `data-done`, or the reason it was refused. When the action waits for a person (`ask`), nothing is saved yet, and `data-asked` is shown instead, such as "We will confirm by email".
- Link previews (OGP), canonical, `/sitemap.xml` and `/robots.txt` come by themselves. Keep a page out with `"noindex": true`. `/404` is the page for what is not found.
- Send pictures with `upload` (a form takes files too: `<input type="file" name="photo">`, if `public` has `upload`) and use `/files/<id>`. Visitors only see files used in pages or in published text.
- Scripts on pages run isolated from the workspace. `localStorage` and cookies do not work.
- To change one page, read just that one: `blueprint` with `path: "plugins.site.pages./news"`. A page with `"ask": true` asks a person the next time it changes.

## On a site you already have

Any HTML, anywhere, can load `banto.js` and use the same lists and forms. `"plugins": { "site": {} }` is enough. Here the browser draws them.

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

Before such a page goes live, pass its HTML to `check` (or `banto check @page.html`). It names collections, fields and conditions that do not exist, what visitors may not see, and forms that would be refused. `check` is only for other sites: the workspace and its own pages are checked by `plan` and `apply`.
