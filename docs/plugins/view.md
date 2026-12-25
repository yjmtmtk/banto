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
| `record` | one record in full: an invoice with its lines, a patient with their visits | `where` says which, `with`, `sort`, `limit` (1, up to 20) |
| `feed` | what was written or happened, newest first, with long text and pictures: reports, comments | `by` (a date or time field), `fields`, `limit` |
| `numbers` | a few large figures | `measures` (up to 8), `unit`, `than` (what to compare with) |
| `bars` | how much of each, or in each month | `by`, `split`, `measures` (one), `unit`, `sort`, `limit` |
| `line` | how something goes over time | `by`, `split`, `measures` (up to 3 on one scale), `unit`, `limit` |
| `matrix` | figures by two things, such as shops and months, staff and clients | `by` (the rows), `across` (the columns), `measures` (one), `unit`, `limit` (rows) |
| `progress` | how much of a goal is reached: seats sold, a budget spent, stock against what there should be | `value` (a number field), `goal` (a number field or a number), `unit`, `sort`, `limit` |
| `board` | what stands where: a column for each state | `by` (a select field), `fields`, `sort`, `limit` |
| `calendar` | what is on which day, month by month | `by` (a date or time field), `to` or `until` for what takes several days, `color`, `fields` |
| `week` | seven days by the hour: appointments, lessons, shifts | `from`, `to` (time fields; without `to` each takes half an hour), `color`, `fields` |
| `gantt` | bars over time: who or what is taken when, and what is free; projects | `from`, `to` or `until`, `lane`, `span`, `color`, `value` and `goal`, `after`, `fields` |

- `fields`: the first one names the record. Left out, the view takes what names it and a few short fields, of those the reader may read. Better name them when you know what matters.
- `measures`: a name for the person, and what to compute, as in `summarize`: `count()`, `sum(total)`, `avg(price * qty)`, `min(…)`, `max(…)`. Left out, it counts.
- `by` for `bars`, `line` and `matrix`: a field or an expression, such as `month(day)`, `day`, `customer`, `state`, `weekday(day)`. `product.group` looks at the record it refers to. A `line` needs a time: `month(…)`, `year(…)`, `date(…)`, a date field, or a time field for what was measured at each moment. Months and days without records are there too.
- `gantt`: `lane` is whom or what the bars belong to, such as a room, a truck or a person. All of them are there, also those with nothing in them, as long as there are at most 50. Without `lane` each record has a row of its own. With dates, `to` is the last day and counts, and `until` is the day it is free again, such as the day a guest leaves. A record without an end goes on. `span` is what is on the screen at first: `day` (needs times), `week`, `month` (five weeks), `quarter`, `year`. The person can change it and go back and forth.
- `value` and `goal` in `gantt` fill each bar as far as the work has come, such as `"value": "percent", "goal": 100` or `"value": "spent", "goal": "budget"`. `after` is a field that refers to records of the same collection, the ones that have to be done before, and draws a line from them.
- `than` in `numbers`: one name and a condition, such as `"than": { "Last month": "month(day) == month(add(today(), -1, 'months'))" }`. It stands in for `where`, so put everything in that both have in common. Under each figure comes how much more or less it is. A month that has only begun looks small beside a full one: compare the same days if that matters.
- `color` in `calendar`, `week` and `gantt`: a select field, such as the state or the kind.
- `with`, in every display of records: up to 4 collections whose records refer to this one, such as `["lines", "payments"]`. They come under a record once it is open. Or, to choose: `{ "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }`.
- `split` in `bars` and `line`: a second thing to group by, such as `"by": "month(day)", "split": "shop"`. The largest five get a color. Bars stand on top of each other, so they take `sum` or `count`.
- `unit`: what follows a number, one for all or one for each measure.
- `limit`: up to 200. Of `bars` over time and of a `line` the latest come, of other `bars` the largest, unless `sort` says otherwise.
- Write `title` and the names in `measures` in the language of the person.

By itself come: labels from the blueprint, a mark in its color for each state (the first select field shown; the color goes by the order of its options), one day at a time of a `week` on a phone, the names of what a reference leads to, dates and numbers as people write them, everything of a record on a tap, a search, sorting by a column, the numbers behind a chart. When there are more records than `limit`, the search asks the workspace, and columns are not sorted.

A view only shows. For buttons, forms, or a look of its own, make a shortcut with `html`: `shortcuts` with `guide: true`.
