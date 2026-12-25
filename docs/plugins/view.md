# Plugin: view, records on a screen

Shows records on a screen with ready-made displays. You say what to show, and Banto draws it: on a phone and on a wide screen, light and dark, in the language of whoever opens it. No HTML to write.

`"plugins": { "view": {} }` in the blueprint is all it takes. The only setting is `map`, for [maps with streets](#a-map-with-streets).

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

Choose by what the person wants to know. `numbers`, `bars` or `line`, and `table` answer most questions. Take the plainest that does, and an unusual one when somebody names it or when it shows at a glance what the others do not.

### One or a few figures

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `numbers` | large figures: measures, and than to compare, such as { "Last month": condition } | `measures` `unit` `than` |
| `gauge` | one figure on a dial against a goal: one measure, goal a number or an expression such as sum(budget) | `measures` `unit` `goal` |
| `countdown` | how many days are left until each date, the nearest first: by is a date field | `by` `fields` `sort` `limit` `with` |

### Compare amounts

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `bars` | a bar for each: by, one measure, split for the parts of a bar | `by` `measures` `unit` `limit` `split` `sort` |
| `columns` | standing bars for a few short names: by, one measure, split | `by` `measures` `unit` `limit` `split` `sort` |
| `dumbbell` | two figures of each on one line, such as this year and last: by, two measures | `by` `measures` `unit` `limit` `sort` |
| `targets` | a bar for each with a mark where it should be: by, two measures, what is and what should be | `by` `measures` `unit` `limit` `sort` |
| `movers` | what went up and what went down: by, one measure, where for now, than for then | `by` `measures` `unit` `limit` `than` |
| `slope` | a line for each from then to now: by, one measure, where for now, than for then | `by` `measures` `unit` `limit` `than` |
| `podium` | the first three on a podium and the others below: by, one measure | `by` `measures` `unit` `limit` |
| `pareto` | the few that make up most (ABC analysis): by, one measure | `by` `measures` `unit` `limit` |
| `radar` | strengths and weaknesses on 3 to 8 axes: by for the axes, one measure, split for up to 3 to compare | `by` `measures` `unit` `limit` `split` |
| `pyramid` | two sides against each other, such as age groups of men and women: by for the rows, split with two values | `by` `measures` `unit` `limit` `split` |
| `likert` | answers from bad to good on both sides of a middle: by is the question, split the answer, a select field in order | `by` `measures` `unit` `limit` `split` |
| `pictogram` | a row of pictures for each: by, one measure, icon a sign such as 🍎, step how much one stands for | `by` `measures` `unit` `limit` `icon` `step` |
| `bubbles` | circles as large as the amount: by, one measure | `by` `measures` `unit` `limit` |
| `words` | words as large as they are frequent, such as tags: by | `by` `measures` `unit` `limit` |
| `matrix` | figures by two things: by for the rows, across for the columns, one measure | `by` `measures` `unit` `limit` `across` |

### Parts of a whole

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `pie` | shares in a ring: by, one measure | `by` `measures` `unit` `limit` |
| `waffle` | shares as 100 squares: by, one measure | `by` `measures` `unit` `limit` |
| `treemap` | many shares as areas: by, one measure, split for groups | `by` `measures` `unit` `limit` `split` |
| `sunburst` | shares in two rings: by inside, split outside, one measure | `by` `measures` `unit` `limit` `split` |
| `mosaic` | shares in both directions: by for the widths, split for the heights, one measure | `by` `measures` `unit` `limit` `split` |
| `waterfall` | what adds to a sum and what takes from it: by and one measure, or up to 8 measures as steps, such as sum(sales) and sum(-cost) | `by` `measures` `unit` `limit` `sort` |

### Over time

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `line` | by is a time such as month(day), up to 3 measures, split | `by` `measures` `unit` `limit` `split` |
| `area` | a total and its parts over time: by is a time, one measure, split | `by` `measures` `unit` `limit` `split` |
| `shares` | how shares change: by is a time, one measure, split | `by` `measures` `unit` `limit` `split` |
| `cumulative` | a running total: by is a time, one measure, split, goal a number | `by` `measures` `unit` `limit` `split` `goal` |
| `years` | month by month, this year over earlier ones: by is a date field, one measure | `by` `measures` `unit` |
| `control` | whether a value stays within its usual limits: by is a time, one measure | `by` `measures` `unit` `limit` |
| `candles` | open, high, low and close of each day: by is a date field, open, high, low, close number fields | `by` `open` `high` `low` `close` `unit` |
| `sparks` | a small line for each of many: by is a time, split what the lines are of, one measure | `by` `measures` `unit` `limit` `split` |
| `bump` | how the ranking changes: by is a time, split who is ranked, one measure | `by` `measures` `unit` `limit` `split` |
| `heatmap` | a year of days, the more the darker: by is a date field, one measure | `by` `measures` `unit` |
| `punchcard` | the busy hours of a week: by is a time field, one measure | `by` `measures` `unit` |
| `cohort` | how many come back month after month: from is the first date, such as customer.joined, by the date of what happened, one measure | `from` `by` `measures` `unit` |

### How numbers are spread

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `histogram` | how often which size occurs: by is a number field, step the width of a column | `by` `step` `measures` `unit` |
| `boxes` | the middle and the range of each group: by is what to group by, value a number field | `by` `value` `unit` |
| `strip` | each record as a dot, by group: by, value a number field | `by` `value` `unit` `fields` `with` |
| `scatter` | whether two numbers go together: x and y are number fields, size and color | `x` `y` `size` `color` `fields` `with` |

### Steps and flows

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `funnel` | how many get from step to step: by is a select field, steps its values in order, without those that are no step, such as lost | `by` `steps` `measures` `unit` |
| `sankey` | how much goes from where to where: by, across, one measure | `by` `measures` `unit` `limit` `across` |
| `flow` | work in the order it depends on: after is the field that refers to what comes before, color | `after` `color` `fields` `with` |

### Records

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `table` | records in rows: fields, sort, limit | `fields` `sort` `limit` `with` |
| `cards` | a block for each: fields, image a file field | `image` `fields` `sort` `limit` `with` |
| `list` | short lines under headings: by is what the headings are, fields | `by` `fields` `sort` `limit` `with` |
| `record` | one in full, where says which, with the collections that belong to it | `sort` `limit` `with` |
| `paper` | one as a document, such as an invoice: where says which, with its lines, sum the field to total | `with` `sum` `unit` |
| `compare` | 2 to 6 side by side, with what differs: where says which, fields | `fields` `sort` `limit` `with` |
| `feed` | newest first, with long text and pictures: by is a date field | `by` `fields` `limit` `with` |
| `history` | all that happened to one record, over several collections: where says which, with such as ["calls", "orders"] | `with` |
| `timeline` | milestones in their order: by is a date field, fields, color | `by` `color` `fields` `sort` `limit` `with` |
| `contacts` | people with phone and mail: fields, the name first, by for the headings | `by` `image` `fields` `sort` `limit` `with` |
| `menu` | names with prices: by is what the headings are, value the price, image | `by` `value` `unit` `image` `fields` `sort` `limit` `with` |
| `reviews` | what people wrote, with stars: value is the number of stars, fields, the text first | `value` `fields` `sort` `limit` `with` |
| `faq` | questions that open to their answers: fields, the question first, by for the headings | `by` `fields` `sort` `limit` `with` |
| `gallery` | pictures first: image a file field, fields | `image` `fields` `sort` `limit` `with` |
| `slides` | one after the other in large, for a screen on the wall: image, fields, step the seconds until the next | `image` `step` `fields` `sort` `limit` `with` |
| `pairs` | before and after, one picture over the other: image and image2 are file fields | `image` `image2` `fields` `sort` `limit` `with` |

### How things stand

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `board` | a column for each state: by is a select field, fields | `by` `fields` `sort` `limit` `with` |
| `swimlanes` | a board with a row for each person or project: by is a select field, lane | `by` `lane` `fields` `sort` `with` |
| `progress` | how much of a goal: value a number field, goal a number field or a number | `value` `goal` `unit` `fields` `sort` `limit` `with` |
| `checklist` | what is done and what is not: value is a yes/no field, by for the headings | `by` `value` `fields` `sort` `limit` `with` |
| `deadlines` | overdue, today, this week, later: by is a date field, where without what is done | `by` `fields` `sort` `limit` `with` |
| `levels` | stock against its least: value a number field, low and goal number fields or numbers, the emptiest first | `value` `low` `goal` `unit` `fields` `sort` `limit` `with` |
| `plan` | every seat, room or table with its state: color is a select or yes/no field, by puts them in groups such as floors, row and column are number fields that say where each one is | `by` `color` `row` `column` `fields` `with` |
| `queue` | large numbers for a screen on the wall, such as who is called: by is a select field, steps the values to show | `by` `steps` `fields` `sort` |

### Dates and hours

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `calendar` | a month: by is a date field, to or until for what takes several days, color | `by` `to` `until` `color` `fields` `with` |
| `agenda` | what comes next, day by day: by is a date field, color | `by` `color` `fields` `sort` `limit` `with` |
| `year` | twelve months with their days in color: from, to, color | `from` `to` `until` `color` `fields` `with` |
| `week` | seven days by the hour: from and to are time fields, color | `from` `to` `color` `fields` `with` |
| `day` | one day by the hour with a column for each person or room: from, to, lane, color | `from` `to` `lane` `color` `fields` `with` |
| `planner` | who does what on which day, such as a list of shifts: by is a date field, lane, color, span week or month | `by` `lane` `color` `span` `fields` `with` |
| `attendance` | a mark for each person and day, with sums: by is a date field, lane, color is a select or yes/no field | `by` `lane` `color` `span` `fields` `with` |
| `timetable` | the same every week: by is the weekday, 1 for Monday, row the hour or period, color | `by` `row` `color` `fields` `with` |
| `gantt` | bars over time: from and to (the last day) or until (free again from then on), lane whom or what they belong to, span day, week, month, quarter or year, color, value and goal fill the bars, after draws lines from what comes before | `from` `to` `until` `lane` `span` `color` `value` `goal` `after` `fields` `with` |

### What belongs to what

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `tree` | what stands under what: parent refers to the same collection, value a number field to add up | `parent` `value` `unit` `fields` `with` |
| `org` | the same as boxes from top to bottom, such as an organisation: parent, image | `parent` `image` `fields` `with` |
| `mindmap` | the same as branches from the middle: parent | `parent` `fields` `with` |
| `network` | who is connected with whom: by and across, two references or fields, one measure for how much | `by` `measures` `unit` `limit` `across` |

### Places

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `japan` | the prefectures, the more the darker: by is the prefecture, one measure | `by` `measures` `unit` |
| `usa` | the states, the more the darker: by is the state, one measure | `by` `measures` `unit` |
| `map` | pins on a map with streets, once map is in the settings of the plugin: x is the longitude, y the latitude, both number fields, color, route a field in whose order they are numbered and joined, such as the time of a delivery | `x` `y` `color` `route` `fields` `with` |
| `places` | points where they lie, without streets: x is the longitude, y the latitude, both number fields, color | `x` `y` `color` `fields` `with` |

### To print or to scan

| `show` | For, and what to give it | Takes |
| --- | --- | --- |
| `labels` | labels with a QR code: code is the field in the code, fields, value the price | `code` `value` `unit` `fields` `sort` `limit` `with` |
| `ticket` | one large ticket or card with a QR code: where says which, code, image, fields | `code` `image` `fields` `sort` `limit` `with` |

### What they take

- `fields`: the first one names the record. Left out, the view takes what names it and a few short fields, of those the reader may read. Better name them when you know what matters.
- `measures`: a name for the person, and what to compute, as in `summarize`: `count()`, `sum(total)`, `avg(price * qty)`, `min(…)`, `max(…)`. Left out, it counts. To take away, put the minus inside: `sum(-cost)`. Shares, areas and whatever else adds up take only `sum` and `count`.
- `by`, `split` and `across` where figures are grouped: a field or an expression, such as `month(day)`, `day`, `customer`, `state`, `weekday(day)`. `product.group` looks at the record it refers to. Over time it needs a time: `month(…)`, `year(…)`, `date(…)`, a date field, or a time field for what was measured at each moment. Months and days without records are there too.
- `split`: a second thing to group by, such as `"by": "month(day)", "split": "shop"`. The largest five get a color.
- `where` and `than`: `than` is one name and a condition, such as `"than": { "Last month": "month(day) == month(add(today(), -1, 'months'))" }`. It stands in for `where`, so put everything in that both have in common. A month that has only begun looks small beside a full one: compare the same days if that matters.
- `color`: a select field, such as the state or the kind. `plan`, `attendance`, `year`, `agenda`, `timeline`, `timetable`, `scatter`, `places` and `flow` also take a yes/no field.
- `lane`: whom or what something belongs to, such as a room, a truck or a person. All of them are there, also those with nothing in them, as long as there are at most 50.
- `to` and `until`: with dates, `to` is the last day and counts, and `until` is the day it is free again, such as the day a guest leaves. A record without an end goes on. In a `week` without `to` each takes half an hour.
- `span`: what is on the screen at first. The person can change it and go back and forth. In a `gantt`, `day` needs times, and `month` is five weeks.
- `value` and `goal` in a `gantt`: such as `"value": "percent", "goal": 100` or `"value": "spent", "goal": "budget"`. `after` refers to records of the same collection, the ones that have to be done before.
- `with`, in every display of records: up to 4 collections whose records refer to this one, such as `["lines", "payments"]`. They come under a record once it is open. Or, to choose: `{ "of": "payments", "by": "invoice", "fields": ["day", "amount"], "sort": "-day" }`. In a `history`, `on` in there names the date field that says when it happened.
- `x` and `y` of a `map` or `places`: `x` is the longitude, `y` the latitude.
- `code`: up to 213 bytes fit in a QR code. A link, a number or the id of the record will do.
- `unit`: what follows a number, one for all or one for each measure.
- `limit`: up to 200, of `record` 20, of `compare` 6. Of a time the latest come, of anything else the largest, unless `sort` says otherwise.
- Prefectures and states are recognised by name, in English or Japanese, and by their number or letters, such as 13 or CA. So `by` may be a text, a select field or `customer.prefecture`.
- Write `title` and the names in `measures` in the language of the person.

Displays that need every record, such as `boxes`, `scatter`, `tree`, `plan` and `levels`, go on reading up to 2,200 of them, and say so when there are more. `where` makes them fewer.

By itself come: labels from the blueprint, a mark in its color for each state (the first select field shown; the color goes by the order of its options), one day at a time of a `week` on a phone, the names of what a reference leads to, dates and numbers as people write them, everything of a record on a tap, a search, sorting by a column, the numbers behind a chart. When there are more records than `limit`, the search asks the workspace, and columns are not sorted.

## A map with streets

`map` draws pins on a map that a person can move and zoom, with [Leaflet](https://leafletjs.com), which comes with Banto. The map behind the pins comes from another server, so it works only once the workspace turns it on:

`"plugins": { "view": { "map": true } }`

| `map` | |
| --- | --- |
| `true` | the standard: the whole world, by [OpenFreeMap](https://openfreemap.org), made from OpenStreetMap. Free, without an application or a key, also for businesses, and without a promise that it always runs. Banto draws it itself, light or dark like the page, with names in the language of the reader where the map knows them |
| `"gsi"` | Japan only, by the Geospatial Information Authority (国土地理院). Free, without an application, as long as the source is named, which the page does |
| `{ "url": "https://…/{z}/{x}/{y}.png", "credit": "…", "link": "https://…", "max": 18 }` | any other that serves pictures, such as a provider you have a contract with. `credit` is how it wants to be named. Whatever key stands in `url` is seen by everybody who opens a map. It has to work without the address of the site, which browsers do not tell from these pages. The server of OpenStreetMap itself wants to hear it, so take a provider that uses its data. A person has to agree to this one |

- That server learns which part of the map somebody looks at, and from which internet address, as with any map on a website. It hears neither the address of the workspace nor anything else from a record.
- When the map does not come, the pins are there all the same, and open as always. The page says so in a line below.
- Without the setting, `places` shows the same points on a plain ground, and asks nobody.
- A record needs two number fields, for the latitude and the longitude, such as 43.342 and 142.383. Banto looks up no addresses. When you write a record with an address, look the place up yourself and write both numbers along with it. When you are not sure of a place, leave them empty rather than guess: the page says how many have none.
- Pins close to each other stand together with their number until somebody comes nearer. On a phone, one finger scrolls the page and two move the map. A tap opens the record, with a link to the place in a map app.
- `route` numbers the pins and joins them with a line, such as `"route": "time"` for the deliveries of a day. The line shows the order, not the roads.

## A copy of the map in the workspace

Nobody has to do this. It is for whoever wants no other server to learn who looks where, or a map that stays when OpenFreeMap does not. Views stay as they are, whichever it is. One command does it, and one goes back. Run it for the person, or give it to whoever runs the workspace:

```sh
banto map japan                        # says how large it is and what that costs, and changes nothing
banto map japan --yes                  # copies it, and all maps show it from then on
banto map off                          # back to OpenFreeMap
```

- Any area goes, as `west,south,east,north` in degrees, several with spaces between them: `banto map 139.5,35.5,140,35.9`. All of it is `banto map world`. For a town or a region, look its edges up yourself.
- In December 2026 Japan was 1.7 GB, a city with its surroundings 30 to 130 MB, and the world 88 GB. It lies with the other files of the workspace: on Cloudflare in R2, where 10 GB are free and more costs 0.015 dollars a GB and month.
- It comes from the file OpenFreeMap publishes every week, and only the parts that are needed are fetched. If it stops, the same command goes on. The same command some months later brings the newest map.
- Outside of the area only coasts, countries and large cities are drawn, and the page says so.
- The copy that is not used any more goes by itself like any file, after 90 days. `banto delete-file` with its id removes it at once.
- In the settings it is `"map": { "file": "file_…" }`. What it holds is no secret: whoever knows the address of the file can read it without a key.

A view only shows. For buttons, forms, or a look of its own, make a shortcut with `html`: `shortcuts` with `guide: true`.
