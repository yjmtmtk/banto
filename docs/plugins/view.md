# Plugin: view, records on a screen

Shows records on a screen with ready-made displays. You say what to show, and Banto draws it: on a phone and on a wide screen, light and dark, in the language of whoever opens it. No HTML to write.

`"plugins": { "view": {} }` in the blueprint is all it takes. There are no settings.

## When someone says "show me"

1. `show_view` with a `title` and a `view`. It returns a link, and in `rows` how much there is to see. If that is 0, say so instead of sending them to an empty page.
2. Give the link to the person. The first time on a device they show who they are with it, then the page opens.

```json
{
  "title": "Orders this month",
  "view": [
    { "show": "numbers", "of": "orders", "where": "month(day) == month(today())", "measures": { "Sales": "sum(total)", "Orders": "count()" }, "unit": { "Sales": "USD" } },
    { "show": "bars", "of": "orders", "by": "month(day)", "measures": { "Sales": "sum(total)" }, "title": "By month" },
    { "show": "table", "of": "orders", "where": "month(day) == month(today())", "sort": "-day" }
  ]
}
```

- The page always shows the records as they are when it is open, and goes on following them.
- Whoever has the link and is a member here can open it, and sees only what they may read. Without signing in nobody sees anything.
- It is not on the dashboard, and gone after 7 days. "Keep it": `save_shortcut` with the `id` and nothing else. "Everybody should have this": then `share_shortcut`.
- "Rather by customer": `show_view` with the `id` and the new `view`. The link stays.
- When one answer is enough, such as a single number, give it in the conversation.

## The displays

Up to 6 in one view, from top to bottom. Each has `show`, `of` (the collection), and if needed `where` (a condition as in `find`) and `title` (a heading).

| `show` | For | Also takes |
| --- | --- | --- |
| `table` | records in rows, to read and compare | `fields`, `sort`, `limit` |
| `cards` | records one by one, with a picture | `fields`, `sort`, `limit`, `image` (a file field) |
| `numbers` | a few large figures | `measures` (up to 8), `unit` |
| `bars` | how much of each, or in each month | `by`, `measures` (one), `unit`, `sort`, `limit` |
| `line` | how something goes over time | `by`, `measures` (up to 3 on one scale), `unit`, `limit` |
| `board` | what stands where: a column for each state | `by` (a select field), `fields`, `sort`, `limit` |
| `calendar` | what is on which day, month by month | `by` (a date or time field), `fields` |

- `fields`: the first one names the record. Left out, the view takes what names it and a few short fields, of those the reader may read. Better name them when you know what matters.
- `measures`: a name for the person, and what to compute, as in `summarize`: `count()`, `sum(total)`, `avg(price * qty)`, `min(…)`, `max(…)`. Left out, it counts.
- `by` for `bars` and `line`: a field or an expression, such as `month(day)`, `day`, `customer`, `state`, `weekday(day)`. A `line` needs a time: `month(…)`, `year(…)`, `date(…)` or a date field. Months and days without records are there too.
- `unit`: what follows a number, one for all or one for each measure.
- `limit`: up to 200. Of `bars` over time and of a `line` the latest come, of other `bars` the largest, unless `sort` says otherwise.
- Write `title` and the names in `measures` in the language of the person.

By itself come: labels from the blueprint, the names of what a reference leads to, dates and numbers as people write them, everything of a record on a tap, a search, sorting by a column, the numbers behind a chart. When there are more records than `limit`, the search asks the workspace, and columns are not sorted.

A view only shows. For buttons, forms, or a look of its own, make a shortcut with `html`: `shortcuts` with `guide: true`.
