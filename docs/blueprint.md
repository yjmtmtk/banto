# Writing a blueprint

A blueprint is one JSON that says everything about a workspace: the shape of its data, its rules, the actions people can take, and who may do what.
An action works over HTTP, MCP and the CLI as soon as it is written.

```json
{
  "name": "Workshop bookings",
  "description": "Workshop sessions and their bookings",
  "timezone": "Europe/London",
  "collections": {}, "actions": {}, "roles": {}, "hooks": {},
  "jobs": {}, "when": {}, "inbox": {}, "apps": {}
}
```

Names use letters, digits and `_`. Those of collections, actions and roles are lowercase, such as `quote_lines`. What people see goes in `label`, what an AI should know in `description`. Write both in the language of the workspace.
Use `description` for what the values cannot tell: what the sign of a number means, how to write something, what not to do.

## collections: data and rules

```json
"sessions": {
  "label": "Session",
  "sort": "startsAt",
  "fields": {
    "title": { "type": "text", "required": true, "maxLength": 80 },
    "startsAt": { "type": "datetime", "required": true },
    "capacity": { "type": "number", "integer": true, "min": 1, "required": true },
    "booked": { "type": "rollup", "from": "bookings", "via": "session", "op": "sum", "field": "seats", "where": "state != 'cancelled'" },
    "left": { "type": "formula", "expr": "capacity - booked" }
  },
  "rules": [{ "check": "left >= 0", "message": "There are not enough seats left" }]
}
```

| Type | Value | Settings |
|---|---|---|
| `text` `markdown` | Text | `maxLength` `pattern` (a regular expression for the whole text) |
| `number` | Number | `integer` `min` `max` |
| `boolean` | true / false | |
| `date` | `2026-12-23` | |
| `datetime` | ISO 8601, stored in UTC | |
| `select` | One of the options | `options` `labels` (display names, like `{"draft": "Draft"}`) `multiple` |
| `ref` | Id of another record | `to` `multiple`, and `match` `sort` `make` when it finds its record by itself |
| `member` | Id of a member | `multiple` |
| `file` | Id of a file | `accept` (a list: `["image/*", ".pdf"]`) `multiple` |
| `list` | A few small rows, such as the lines of an order. Expressions cannot add them up or find the lowest; for that, make them a collection of their own and use `rollup` | `fields` |
| `json` | Any JSON | |
| `formula` | Computed from other fields | `expr` |
| `rollup` | Sums up the records that refer to this one | `from` `via` (the ref on their side) `op` (count sum min max) `field` `where` |

Any field takes `label` `description` `required` `default` (a value or `"=expression"`) `unique` `locked`. A unit in the label, like `Refund (USD)`, is shown after the number.

A confirmation names a record by its first `text` field that has a value, so put the name or the number people know it by before codes and units.

- A `default` can use the other fields of the same record: `"price": { "default": "=product.price", "locked": true }` keeps the price of that day, so that a later price does not change old orders. They are worked out in the order they need each other, wherever the fields stand. In an action on a record, the default of an input can use that record: `"refund": { "default": "=amount" }`.
- Nobody writes a **`locked`** field directly. Only actions change it. Use it for states, who approved, and amounts that are settled.
- **Compute numbers that keep changing. Do not store them.** Make seats left, stock and balances a `rollup`. Nothing is forgotten or returned twice.
- **`rules`** are checked at the end of every write, on the record and on the parents that sum it up. Adding one booking is enough to protect `left >= 0` of its session. A record that broke a rule already, because the rule came later or time passed, can still be changed if that makes it no worse: nothing the rule reads is different, or a comparison such as `sum <= max` comes no further from being true. The answer names it under `stillBroken`. What held before has to hold after, and `require` in an action, a new record and an import get no such allowance.
- `<` `<=` `>` `>=` with an empty field are not true, so such a record is refused. `==` and `!=` take empty as a value: two empty fields are equal, so a match not played yet counts as a draw under `home == away`. Add `home != null`. To allow empty, write `end == null or end > start`.
- `ask`: when to ask a person. `"ask": { "delete": true, "update": "before.price != price" }` applies whichever action writes it, and to banto too. `before.field` is the value before the change. Past a reference, as in `before.customer.credit`, it is the record it referred to then, with the values that one has now.
- **A `ref` with `multiple`** suits plain belonging, such as the tags of an article. `has(tags, 'tag_…')` finds them, and a `rollup` with `"via": "tags"` counts them for each tag. As soon as the pair itself has something to say, such as a quantity, a price or a date, make a collection in between with two refs, like the lines of an order.
- `unique` also works for several fields together, on the collection. "The same person cannot book the same session twice": `"unique": [{ "fields": ["session", "person"], "where": "state != 'cancelled'", "message": "Already booked" }]`, or just `[["session", "person"]]`. Make the person a `ref` to a collection of people when they come back often: names typed twice are rarely the same. Text is compared as it is, and a record with one of the fields empty is not compared.
- `noOverlap` keeps two records from taking the same time: `"noOverlap": [{ "by": ["room"], "from": "startsAt", "to": "endsAt", "where": "state != 'cancelled'", "message": "The room is taken" }]`. For rooms, equipment, vehicles, shifts, or a stylist's appointments. `to` may be a formula, so length works too: `"endsAt": { "type": "formula", "expr": "add(startsAt, minutes, 'minutes')" }`. One may start when another ends. An empty `to` has not ended yet and takes all time from its start, so a second open shift is refused too. A record without `from` takes no time at all, such as a visit that is not planned yet; make `from` `required` if every record should count. Without `by`, it holds for the whole collection. `from` and `to` are two fields; for one record a day, use `unique` with the date.
- **Several of the same kind**, such as 5 rooms of a type or 12 bicycles: add `"max"` to `noOverlap`, a number or an expression on the fields in `by`. `"noOverlap": [{ "by": ["kind"], "from": "arrives", "to": "leaves", "max": "kind.count", "amount": "rooms", "message": "Fully booked" }]`. It counts at the busiest moment. When the number goes down later, records that already exist stay and can still be changed, as long as they take no more time or more of them. So look for them then. `amount` names the number field that says how many one record takes; one without it. With `max`, `to` must be a stored field: give it a default such as `"=add(startsAt, minutes, 'minutes')"`, and set it in the action that moves the start.
- **Closed days**: keep them as records and name them in the rule, `"closed": { "in": "closures", "from": "first", "to": "last", "message": "We are closed" }`. Bookings then are refused, and `free_time` leaves these times out. With date fields both days are closed, and an empty `to` means that one day. A field in `closures` with the same name as one in `by`, such as `stylist`, says for whom it holds; empty means for all. Bookings that are there already stay, and can still be changed or made shorter, so look for them when someone adds a closure.
- **When is something free?** `free_time` answers from the same rule: `{ "collection": "stays", "from": "2027-05-01", "to": "2027-05-31", "length": "2d" }`. `by` says whose time; leave one of its fields out to look at every room or person. `hours` keeps to opening hours. A `to` that is a day includes that day. In the answer, `to` is when the free time ends, so with dates it is the first day that is taken again. Never work it out from a list of bookings.
- **Numbers that go up by one**, such as invoice numbers: keep a record for the series, let it know the last number, and take the next as a default. `"series": { "fields": { "last": { "type": "rollup", "from": "invoices", "via": "series", "op": "max", "field": "no" } } }`, and in `invoices`: `"no": { "type": "number", "default": "=coalesce(series.last, 0) + 1", "unique": true, "locked": true }`. A deleted record gives its number back, so cancel invoices with a state instead.
- **A figure that will be asked for as of an earlier day**, such as the stock at the end of a month: do not overwrite one number. Record every change with its day, `moves` with `item`, `qty` (negative when it goes out) and `on`, and let a `rollup` give the stock of now. Then `summarize` with `"where": "on <= '2026-11-30'"`, `"group": ["item"]`, `"measures": { "stock": "sum(qty)" }` gives that of then. For prices, keep a record for each with the day it holds `from`, and take the latest: `"where": "item == 'item_…' and from <= '2026-11-30'"`, `"sort": "-from"`, `"limit": 1`.
- **Money with tax**: round once for the whole invoice and tax rate, not on every line. Keep the lines exact, sum them with a `rollup`, and `round()` the total.
- **Decimals** come out as on paper: `0.1 + 0.2` is `0.3`, so `paid >= total` is true when it is paid to the cent. Results have 15 digits, and what comes from adding or taking away has at most 8 decimals. A `rollup` with `sum` takes each value to 8 decimals and adds those. With a value of 1,000,000,000,000,000 or more among them it is empty.
- `title` is the field a record goes by where it is named, in confirmations, lists of changes and notices: a text, or a `ref` whose name it takes, such as `"title": "customer"` for orders. Without it, that is the first text or `ref`, and a text below a `ref` only if it is `required`. Say it where the first `ref` names something else, such as a series of numbers or the bill of a month.
- `sort` is the usual order of a list, and gets an index. Write `-startsAt` for newest first. Lists by a reference, a member or a `select` in this order are fast by themselves. For another field, or another order, that a page or a program asks for again and again in a collection of thousands, say so: `"index": [["group", "code"], ["category", "-publishedAt"]]`, first the fields compared with `==`, then the order. At most 8, since each makes every change a little slower.
- `"single": true` is for what there is one of, such as opening hours, the texts of a landing page or the settings of a shop. Make the record with `create`. A second one is refused, and `get`, `update`, `history` and actions on it need no `id`.
- `search` in `find` looks for a piece of text in every text field the reader may see. Collections with a `markdown` field have an index for it, which works for short Japanese words too. `"search": true` adds it to a collection with very many short records, and `false` leaves it out.
  - It finds a word however it is written: `ﾔﾏﾀﾞ` finds `ヤマダ` and `やまだ`, `山田商店` finds `山田 商店`, `渡辺` finds `渡邊`, `cafe` finds `Café`. A number of 7 digits or more is found with and without what stands between them: `0312345678` finds `03-1234-5678`. What it does not even out: slips of the pen, a long vowel left out (`サーバ` and `サーバー`), the reading of a name in kanji, and `+81` for `0`. Search for a shorter piece then. `where` and `unique` compare exactly.
- **Markdown** is stored as written and comes out as HTML when reading with `html: true`. It follows CommonMark, with tables (`:--`, `:-:`, `--:` align a column), `~~strikethrough~~` and check lists (`- [ ]` and `- [x]`, which only show). A line break stays a line break. Bold works next to Japanese brackets, as in `**「A」**です`. A bare URL becomes a link that ends before Japanese text; for a URL with Japanese in it, write `<https://…>` or `[label](https://…)`. Raw HTML comes out as text, and only links to http, https, mailto, tel or a place on the same site work, so text from a public form is safe to show. There are no footnotes and no embedded videos: put a link.
- Every record has `id` `version` `createdAt` `createdBy` `updatedAt` `updatedBy`.

### A reference that finds its record by itself: match

Give a `ref` a `match` when what it points to follows from the other fields, such as the price that holds on that day, or the bill of a customer for a month. Nobody writes such a field, and no `when` has to keep it right. It is found again whenever something it hangs on changes, on either side: also when a price is entered late, or a customer is corrected.

```json
"rate":  { "type": "ref", "to": "rates", "match": "room == this.room and since <= this.day", "sort": "-since" },
"price": { "type": "formula", "expr": "rate.price" },
"bill":  { "type": "ref", "to": "bills", "match": "customer == this.customer and month == month(this.day)", "make": true }
```

- `match` is a condition on the records of `to`. Their fields go by name, those of this record by `this.` At least one part says with `==` what a stored field of `to` has to be. Both sides may use functions and follow references, and other parts may use computed fields. It cannot look at the clock.
- `sort` says which one to take when several match: `"-since"` takes the newest. After that comes the usual order of `to`, then the oldest record.
- `"make": true` makes the record when none matches, once for all who need it. The match may then only say `field == expression`, joined by `and`, and these become its fields. Whoever writes needs no right to make it. It goes when what it was made for is undone, unless others use it.
- Without a match the field is empty, and an empty part fits nothing. Add a rule if that should be refused: `"check": "rate != null"`.
- Links are found after each step of an action, and with `each` when all of its rounds are done, so the next step, `rules` and `when` see them. A link that moves shows in the preview and the journal. It asks nobody, since it only follows. To be asked, put `ask` on what it follows from.
- For something a person may choose otherwise, such as the usual teacher of a course, use a `default` (`"=course.teacher"`), not `match`. For a price that must stay as it was, whatever is entered later, use a `default` with `locked`.

### What looks like something that is there: similar

The same customer comes in twice, once as `㈱ヤマダ` and once as `ヤマダ`, and from then on half of the orders hang on each. `unique` cannot help where two may really have the same name. Name the fields by which one would notice, at most 5 `text` fields:

```json
"customers": { "similar": ["name", "phone", "email"], "fields": { "name": { "type": "text" }, "phone": { "type": "text" }, "email": { "type": "text" } } }
```

- Whoever writes a record that has the same in one of them hears of it with the answer: `"similar": [{ "collection": "customers", "record": "cust_…", "like": "cust_…", "title": "株式会社ヤマダ", "same": ["name", "phone"] }]`. `record` is the one written, `like` the one that was there.
- **It holds nothing up and asks nobody.** The record is saved. Look at both and judge: another person of the same name needs no word. When they are or may be one, say so. To keep one, move over what is missing, let what refers to the other refer to it, and delete the other.
- The same is what a search takes for the same, and besides that without punctuation, the kind of a company (`株式会社`, `(株)`, `Co., Ltd.`), `様` and `御中`, and the order of a name in Latin letters: `Smith, John` is `John Smith`. The whole value counts, not a part of it.
- It comes with `create`, `update`, actions, `preview`, `prepare` and requests, for fields that were just written. `import_csv` says in how many rows and names the first 20, with their `line`. An answer names 20 at most, those with the most fields first.
- Only records and fields the writer may read are named. Visitors hear nothing.
- For what may exist only once, use `unique`. A collection with `similar` cannot move to the archive.

### Closing what is settled: lock

A bill that was sent, a month that was closed, a sheet that was signed: nothing in it may move any more, whatever is corrected elsewhere.

```json
"bills": { "lock": { "when": "sentOn != null", "with": ["orders.bill"], "except": ["paidOn"], "message": "This bill was sent" }, "fields": {…} }
```

- As soon as `when` is true, the record cannot be changed or deleted, by anybody and in any way: `update`, an action, a job, `undo`, an import, the owner. A record made with `when` true is closed at once, complete with what the same change puts into it. `undo` does not take back its making either: open it first, then delete it. Only an import that brought in closed records goes back as a whole. `when` uses fields written in the record itself, not computed ones, and not the clock: let a job set the date when it is time.
- `with` names the references that belong to it. What points here through them cannot be changed, deleted, moved away, or added either. It may go on from there: `["orders.bill", "lines.order"]` closes the lines of those orders too.
- **What the record and those in `with` show stays as it was at that moment**, whatever changes later: a price, a name behind a reference, a link found by `match`. Lists, totals and exports show the same. Whoever changes such a thing elsewhere hears under `stayed` which closed records go on showing the old value.
- `except` names fields that may still change, such as `paidOn`. A field may be in `when` and in `except` too: with `"when": "state != 'draft'"`, a sent bill can still become paid.
- Three things go on moving by themselves: what is computed from the clock, from a field in `except`, or from a `rollup` of records that are not in `with`. So `paid`, a rollup of payments, and `due`, `total - paid`, go on. Do not put payments in `with`.
- To open it again, change the field in `when` so that it is no longer true, with nothing else in that change, or `undo` the closing. Who may write that field may open it, so make it `locked` and give the opening an action, with `ask` if someone wants to be asked. Opened, everything follows again as it is now. An opening by mistake can be taken back with `undo`: the record then shows again what it showed before, as long as nothing in it was changed since.
- With a bill that `match` finds or makes, say what happens to an order that comes after the bill was sent. As above, it is refused. With `and sentOn == null` in the `match`, and an action that makes the next bill, it goes into a bill that is still open.
- When moving in from another system, bring in the old records first and set the closing dates after, or bring in what belongs to them in the same change.

### Who reads, and how much is enough: reads

An AI reads ten thousand customers as easily as one, and reading leaves nothing behind to undo. For collections with personal data, or what a competitor would like to have, write down who reads, and say when it is enough. Set it up when someone asks for it. A collection without `reads` costs nothing and remembers nothing.

```json
"customers": { "reads": { "limit": { "*": 300, "banto": 2000, "phones": 50 }, "tell": 100, "keep": "365d" }, "fields": {…} }
```

- `"reads": true` only writes down: which member read which record on which day, and by which AI or app. Once a day for each record, so reading it again costs nothing and counts for nothing. `keep` is how long, 365 days unless set.
- `limit` is how many **different** records of the collection one member may read a day, by the clock of the workspace. One number holds for everybody. With names of roles, `"*"` is for all others, `banto` for the AI of the owner. Of several roles, the tightest number holds. The owner in person is never stopped, and what they read is not taken from their AI. Visitors are not counted, so give `public` only what anyone may have.
- What would go over the limit is refused as a whole, and nothing of it is shown. The refusal says how many are left. What was read that day can be read again, so work that has begun goes on. A change that was made stays, and its answer then comes without the record (`withheld`).
- It counts what is in a record, whichever way it comes: `find`, `get`, `expand`, a formula that shows something of the record (`customer.phone` in an order), history, changes, previews, refusals that quote it, and files. A CSV file is counted before the first line goes out. Not counted are ids, what a record is called where an answer names it beside something else (`title`), and totals and counts over several records. A `find` for nothing but the field `name` does count every record. So answer "how many" and "how much" with `summarize`. A line of it that stands for a single record counts as that record. `min` and `max` of a text over several are refused.
- `tell`, or a refusal, sets off `customers.read_much` in `when`, once a day for each member. See "when: something else happens".
- The operation `reads` answers who read how much on which day, who read one record (`collection` and `id`), and which records somebody read (`collection`, `day` and `by`). It is for the owner, banto, and roles with `journal` that read all records of the collection.
- `describe` tells each role what is recorded, `perDay` and how many are `left`.
- What an action or a default copies into another collection counts there, not here. The same for a `rollup` that takes the `min` or `max` of a text. Opening a file is heard with `open`.

### What goes by itself when its time is up: erase

Personal data may be kept only as long as it is needed, and nobody remembers to look. Write down when that is, and Obanto erases it for good, day after day. Set it up when someone asks for it, and ask them how long: laws and contracts often say how long something has to stay.

```json
"people": {
  "erase": { "when": "leftOn < add(today(), -60, 'months')", "wait": "7d" },
  "fields": { "name": { "type": "text", "required": true }, "phone": { "type": "text" }, "leftOn": { "type": "date" } }
}
```

- `when` is a condition about one record, like a rule. All records are looked at once a day. One goes when it has been true for as long as `wait`, 7 days unless set and at least `"1d"`, counted from when Obanto first saw it so. Until then whoever corrects the record or the rule keeps it. **Afterwards nothing brings it back**, neither `undo` nor `obanto rewind`.
- **Only some fields**, so that the figures stay for the accounts: `"fields": ["name", "phone"], "instead": { "name": "(erased)" }`. They are emptied, also in everything the record was before, and the rest stays. `instead` puts a fixed value in their place, which a `required` field needs. Name the fields that hold the words, not formulas made from them. Written again later, they go again.
- `"deleted": "30d"` erases records that long after they were deleted. It goes alone or beside `when`. A deleted record for which `when` is true goes as a whole, even with `fields`.
- It goes from everywhere in the workspace: the journal, earlier versions, prepared changes, requests, notices, the archive, closed records that show it, and files that belong to nothing else. The journal keeps that a record was erased and by which rule, not what was in it.
- A record that live records refer to is not erased as a whole, since they would point at nothing. A note tells banto how many stay and why. Use `fields`, or give the other collection an `erase` too, which then goes first.
- To hold something back, such as during a dispute, make it a field: `"leftOn < add(today(), -60, 'months') and not onHold"`.
- **A person agrees once**, when the rule is set or reaches further: another `when`, a shorter `wait` or `deleted`, more `fields`, or whole records instead of fields. They see how many records it concerns now, some of them by name, and when the first go. So do you, in `plan` under `erases`. Compare it with what the person expects before you `apply`. Taking the rule away or making it milder asks nobody.
- The operation `erasures` says what waits, since when and until when, and what stays because it is in use. It is for the owner and banto.
- It does not ask `rules`, `ask` or `lock`, and sets off no `when`. `hooks` do hear `people.delete`, or `people.update` when only fields went, so that other systems can follow.
- A total no longer counts a record that is gone. What a closed record showed as a number stays. Use `fields` where the sums of past years have to stay right.
- What it does not reach: what was copied into other collections (they need an `erase` of their own), files of earlier exports, the CSV file a record was imported from (a note names it, `delete_file` removes it), what was sent to other services, and on Cloudflare the point in time history of 30 days. Records in the archive may go up to two weeks later.

## actions: what people do

An action means something, like cancelling a booking. If any step is refused, nothing happened.

```json
"ship": {
  "label": "Ship",
  "input": {
    "customer": { "type": "text", "required": true },
    "lines": { "type": "list", "required": true, "fields": {
      "product": { "type": "ref", "to": "products", "required": true },
      "qty": { "type": "number", "integer": true, "min": 1, "required": true } } }
  },
  "steps": [
    { "create": "orders", "as": "order", "set": { "customer": "=input.customer" } },
    { "each": "input.lines", "create": "moves", "set": { "product": "=item.product", "qty": "=-item.qty", "order": "=order.id" } }
  ]
}
```

- `on`: the collection it works on. Calls then need an `id`, and `require` and `set` can use the record's fields by name.
- `ask`: when to ask a person. `"ask": "input.refund > 50"` stops only then, `true` every time. It applies to every role, banto included. Write it here when someone says "check with me when…". Do not add it unasked. Where the condition comes out empty, because a value it needs is missing, a person is asked. Until that person agrees, whoever asks does not see what the action would bring out of fields they may not read, with `preview` neither. So a question can stand before showing something: `"shown": { "type": "formula", "expr": "if(agreedOn != null, client.income, null)" }`, with an action that asks and sets `agreedOn`.
- `faceId`: with `true`, this action is always confirmed on the person's device, never in the conversation. Goes with `ask`. Works on collections too. For "always check that it is me for this". When the person wants to be asked about something that weighs much and reaches outside, such as paying out a large sum, put it there with the `ask` and say so. Everything else passes with an answer while the check of the person still counts (see "Confirming in the conversation").
- `approver`: who alone may approve, besides the owner: `"=target.staff.team.head"` for the head of whoever's claim it is, the id of a member, or a role. An expression can choose between names, in quotes: `"=if(target.amount > 1000000, 'owner', 'sales_head')"`. What a field holds is always the id of a member. Where several people are meant, by a role or a `member` field with `multiple`, any one of them is enough (what is also the name of a role means the role). Goes with `ask`, on a collection too (there the fields go without `target.`). They need no right to approve in their role. Whoever decides sees all of the change, also what their role may not read, since nobody can agree to what they do not see. Nobody approves their own request, and when the one named is the one who asks, has left or is not set, only the owner can. It is read from the record as it was before the change, so taking something over does not make one its approver. Who it is gets settled when the request is made: if the head changes while it waits, it stays with the former one and the owner, or ask again. Undoing what they approved goes to them too. Take the name from a record that those who ask cannot change. Without `approver`, the roles say who (see `approve`).
- **Two people in turn**, such as the head and then the accounts: one action for each, where the second needs the first. `"ok_head": { "on": "claims", "ask": true, "approver": "=target.head", "steps": [{ "set": { "headOk": "=now()" } }] }` and `"ok_books": { "on": "claims", "ask": true, "approver": "books", "require": [{ "check": "headOk != null", "message": "The head comes first" }], "steps": [{ "set": { "booksOk": "=now()" } }] }`, with both fields `locked`. Ask for the second once the first has agreed; do not run it with `when`, since one change waits for one answer. The owner can always answer in place of either.
- `input`: what it takes, in the same form as fields.
- `require`: when it may run. a list of `{ "check": expression, "message": why not }`, which all have to hold.
- `steps`: done in order. With `if`, only when that is true.

| Step | Written as |
|---|---|
| Change the record | `{ "set": { "state": "cancelled", "cancelledAt": "=now()" } }` |
| Create | `{ "create": "orders", "as": "order", "set": {…} }` (later steps can use `order.id`) |
| Change other records | `{ "update": "tasks", "where": "project == target.id", "set": {…} }` |
| Delete | `{ "delete": true }` or `{ "delete": "moves", "where": "order == target.id" }` |
| Create unless it is there | `{ "create": "customers", "as": "customer", "unless": "email == input.email", "set": {…} }` creates nothing when one matches, and `customer` is the one that was there, or the first in the order of the collection's `sort` |
| Look up | `{ "find": "repairs", "where": "code == input.code", "as": "repair", "message": "No repair with this number" }` takes the first that matches, in the order of `sort` here, or else of the collection, or else the oldest. With `"sort": "-since"` in a price list, that is the newest price. Without `message` it goes on, and `repair.id` is empty |
| Only sometimes | Add `"if": "input.total > 10000"`. What a step left out would have named with `as` is empty for the later ones, so `order.id != null` tells whether it ran |
| Tell a person | `{ "tell": "owner", "title": "='Rent late: ' & target.tenant.name", "once": "=target.id" }` sends a notice to their phone. See "Telling a person" |
| Repeat for each line | Add `"each": "input.lines"` and read it with `item.` A list on the record works too, `target.lines`, and one on what they refer to, such as the parts of a product: `input.product.parts` |
| Repeat for each day | `"each": "days(input.from, input.to)"` gives `item.date` and `item.number` (from 1) for every day from the first up to, but not including, the last: the nights of a stay. For both ends, `days(input.from, add(input.to, 1, 'days'))` |
| Repeat for each record that matches | `{ "each": { "from": "members", "where": "active" }, "create": "bills", "unless": "member == item.id and month == input.month", "set": { "member": "=item.id", "month": "=input.month", "amount": "=item.fee" } }` bills everyone at once. `item.` reads any field, computed ones too, and follows references. The order is that of `sort` here, or else of the collection. Use `unless` so that running it again bills nobody twice |

- An input cannot be called `id` `version` `reason` `requestId` or `preview`, because every action takes these already, and an action cannot have the name of a standard operation, such as `find` or `update`. One step works on at most 1,000 other records. With more it refuses, and never does only a part.
- After a step that deletes the record itself, `target.` is empty. Put what later steps need from it before the delete.
- `answer`: what whoever runs it hears back, computed after the steps: `"answer": { "state": "=repair.state", "ready": "=repair.readyOn" }`. This is how visitors check something with a number they were given, without a right to read. It shows them whatever you name here, so name only that.

**In `set` and `answer`, a value that starts with `=` is an expression. Anything else is the value itself.** Conditions (`check` `where` `if` `when` `ask` `expr`) are always expressions, without `=`.

## Expressions

- Compare: `==` `!=` `<` `<=` `>` `>=` `in ['a', 'b']` `not in ['a', 'b']`. Combine: `and` `or` `not`. Compute: `+ - * / %`. Join text: `&`, where empty counts as no text
- Text goes in `'…'`. Empty is `null`.
- References can be followed: `session.title`, `order.customer.name`
- Names: fields, `actor.id` `actor.name` `actor.role` `actor.roles` (all of them, see "Several roles, and groups"), `input.…`, `target.…` (the record of an action), `item.…` (one line of a repeat)
- Functions: `now('-2d')` `today('+1d')` `date(x)` `time(x)` (such as 09:30) `month(x)` `year(x)` `weekday(x)` (1 is Monday, 7 is Sunday) `add(x, 3, 'days')` `days(a, b)` `if(c, a, b)` `coalesce(a, b)` `min` `max` `empty` `len` `lower` `upper` `trim` `abs` `round` `floor` `contains(a, b)` `startsWith(a, b)` `replace(x, '-', '')` `has(field with multiple values, value)`

- Write a time like you would write it to a field: `startsAt < '2027-06-03 20:00'` goes by the clock of the workspace. A day beside a moment is its beginning, so `startsAt >= today()` is from midnight on. Text that is no time is refused.
- Dates do not take `+` or `-`. `days(from, to)` counts between two: whole days between dates, and with fractions between moments, so `days(startsAt, endsAt) * 24` are the hours.
- A date with hours or minutes added becomes a moment, counted from midnight in the workspace: opening hours are `"rules": [{ "check": "startsAt >= add(date(startsAt), 9, 'hours') and endsAt <= add(date(startsAt), 18, 'hours')", "message": "We are open from 9 to 18" }]`.

A simple condition in `ask`, such as `input.refund > 50`, is shown to people in words, using the labels of the fields. Others are shown as written, so prefer simple ones there.

## roles: who may do what

```json
"staff": {
  "label": "Front desk",
  "can": {
    "sessions": "read",
    "bookings": {
      "read": true,
      "update": { "where": "createdBy == actor.id", "fields": ["name", "note"] },
      "delete": "ask"
    }
  },
  "run": { "confirm_booking": true, "cancel_booking": true },
  "limit": "60/minute"
}
```

| Written as | Means |
|---|---|
| `true` | May do it |
| nothing / `false` | May not, and does not see that it exists |
| `"ask"` | Asks. Does not run until a person approves |
| `{ "ask": expression }` | Asks only when this is true |
| `{ "where": expression }` | Only records that match, before and after the change |
| `{ "fields": [...] }` | Only these fields. `createdBy` `createdAt` and the like have to be listed too, for example when someone asks what they entered today. `"*"` instead of the array is every field |
| `"*"` | For `read` `create` `update`: every field, also those added later |

- A collection also takes `true` (everything), `"read"`, or `"*"` (everything, with the fields added later). As a name, `"*": true` stands for every collection not named, new ones and new fields included.
- **An action does what its steps say, whatever `can` says.** `run` hands over all of it: `where` and `fields` under `can` hold for what somebody writes themselves, not for what the steps write. That is what makes actions useful, and it is easy to forget: a till that may only `create` sales of its own shop can still ring one up for another shop, if the action takes the shop as `input`. So say at `run` for which records it may be run, `"run": { "close_till": { "where": "shop.manager == actor.id" } }`, or let a `require` compare what is given with who runs it. The `where` at `run` needs an action with `on`.
- **`true` means the fields there are now.** It is stored as a list, and `blueprint` shows it so. A field added later is seen by nobody but the owner, banto and roles with `"*"`, until it is given to a role with `show` (see "Changing it"). So write `true` or a list for staff, visitors and partners, and `"*"` for those who are to see everything, such as a manager or an auditor. Whoever may write without a list of `fields` writes what they read. A role that reads nothing, such as visitors with a form, fills in what is there now.
- What `true` leaves out, and `notes` says so: a computed field or a link that rests on something the role may not read, such as a margin that tells the cost. Name it in `fields` if they are to see it all the same.
- A refusal quotes the condition only to those who may read all it goes by. The others hear the `message`, so write there what they need to know.
- `approve`: may approve requests (`true`, or an array of collection and action names). The array must name everything a request touches: for an action, its own name and every collection it changes. Only works for people. People, keys and changes to the blueprint are for the owner alone, whatever is written here.
- `"free": true` in a collection with `noOverlap` lets a role ask `free_time` without reading the bookings: `"can": { "stays": { "free": true } }` for visitors who book. Only times and numbers come back. Whoever reads the fields the rule goes by, of every record, may ask anyway.
- To check what a role shows, the owner and banto can pass `"as": "<member id>"`, or `"as": "public"` for visitors, to `describe` `find` `get` `summarize` `free_time` `history` and `changes`. The answer is what they would get. Records read this way count for `reads` as read by who looks. With `create` `update` `delete` `restore` and the actions it only tries, and never saves: whether that member may, what would change, the words a refusal has for them, and in `notices` who would be told, which only the owner and banto get to see, not that member. Do this for each role after giving people access.
- `journal`: may read what others did too, of the collections, records and fields they may read anyway. The reason given for a change shows only when no hidden field changed with it. `undo`: may undo their own changes. `upload`: may send files, or the largest one, like `"50mb"`.
- A role named `public` opens that much to anyone without a key, such as visitors of a website. Without it, they can do nothing. Writes are limited to 30 a minute unless `limit` says otherwise. To keep bots from a form, or to take it from one place only, see [Protecting a form](rest.md#protecting-a-form). A question that would keep everyone waiting, such as many `contains()` over a large collection, is turned away; `search` finds words at any size.
- `owner` and `banto`, the AI that runs the workspace, always exist. banto can do everything. `ask` on a role applies to that role only, not to banto. banto stops only at an `ask` on an action or a collection, at the changes listed under "Changing it" below, at purge, and at anything about members and keys.

### Several roles, and groups

A member can have several roles: `save_member` with `"roles": ["sales", "safety"]`, the main one first. So write a role for each thing people do, not one for each combination. A group, such as a committee or a project team, is a role as well. If it only says who belongs to it, it needs no more than `"safety": { "label": "Safety committee" }`, and `approver` and `tell` can name it.

- **Reading adds up, record by record.** Of each record they see the fields shown by those of their roles that let them read this record. If `sales` reads its own orders and `books` the amounts of all, somebody with both sees everything of their own and the amount of the others. What a record does not show is missing in it, and counts as empty in what they filter, sort and sum up.
- **A change has to be allowed as a whole by one of the roles**: the record and every field for what somebody writes themselves, and `run` for an action. It asks a person only if none of the roles that allow it does so without asking.
- `approve` for a request, and `undo` or `journal` with what they are used on, come from one role as well. Two roles never add up to something neither allows.
- Of several `limit`, the tightest holds. Of several `upload`, the largest.
- **A role can hold for a time only.** `save_member` and `invite` take `terms`: `"roles": ["sales", "support"], "terms": { "support": { "from": "2027-01-10", "until": "2027-03-31" } }`. Both days count as a whole, by the clock of the workspace; a time such as `"2027-03-31 18:00"` works too. When somebody only helps out, stands in for a colleague or starts next month, say so when you give the role, so that nobody has to remember. The role ends at that moment, with nothing running for it. Whoever has no other role is out: their keys, devices, AIs and sign-ins do nothing until a role holds again. What they prepared is not carried out, and requests go to others. What they asked for can be approved once they are back; until then it waits.
- In a later `save_member`, a term that is not sent stays, and so does the part that is not sent. `null` takes it away: `"terms": { "support": null }` gives the role for good. A role given anew after it ended needs a new term. For somebody who is away and comes back, send a list, which always says all of it: `"terms": { "support": [{ "until": "2027-05-31" }, { "from": "2027-09-01" }] }`. So do not write a second role or dates into `where` for it. `members` shows as `role` and `roles` what holds now, and in `terms` what begins and ends.
- `actor.role` is the main one. To ask for any, write `has(actor.roles, 'safety')`.
- When who belongs to it differs from record to record, such as the team of a project, use a field instead of a role: `"team": { "type": "member", "multiple": true }`. Then `"where": "has(team, actor.id)"` lets those read it, and `"approver": "=team"` or `"tell": "=target.team"` reaches them.

**Confirming in the conversation** works on a connection where the person has shown once, on their device, that it is them. It ends `"session": "8h"` after their last answer, and at most `"sessionMax": "24h"` after the device check. Both go at the top of the blueprint, and these are the defaults. `"session": "0m"` means the device every time. Making them longer needs the device. The same time counts on the page `/notify`: whoever showed there with their device that it is them decides requests with a press. Erasing for good, keys, invitations and what has `faceId` ask for the device every time.

**Write limits** belong to roles, in `limit`, not to keys. Each member is counted alone. An AI or a program without a `limit`, banto included, may write 1000 times an hour, as a stop for loops (500 records created together count as one). To change that, write `"agentLimit": "3000/hour"` at the top of the blueprint. Only raising it asks a person. People have no such limit.

**Publishing** is not a special feature but a condition: in `read` of `public`, `"where": "state == 'published' and publishAt <= now()"`. Scheduled publishing works with nothing more.

## hooks: telling the outside

```json
"tell_slack": {
  "on": ["inquiries.create", "ask.create", "run.cancel_booking"],
  "when": "contains(message, 'urgent')",
  "url": "$SLACK_URL",
  "body": { "text": "='New inquiry: ' & name" }
}
```

`$NAME` in `url` is read from an environment variable. Always do this for a URL that contains a key. The name cannot begin with `OBANTO_`. Without `body`, only the event and the id are sent.
Field names work when every event in `on` is about the same collection. A failed message is sent again up to 8 times, with growing gaps.
`ask.create` has `ask.id` `ask.title` `ask.reason` `ask.url`. `ask.url` is the link to the page for deciding.

## Telling a person

When someone says "let me know when …", a `tell` step sends a notice to the phone they registered. Set up only what they asked for.

```json
"actions": {
  "rent_late": { "on": "bills", "steps": [{ "tell": "owner", "title": "='Rent late: ' & target.tenant.name", "text": "='Due ' & target.due", "once": "=target.id" }] },
  "too_hot":   { "on": "ovens", "steps": [{ "tell": "owner", "title": "=target.name & ' is at ' & target.temp & ' degrees'" }] },
  "next_day":  { "steps": [{ "tell": "owner", "title": "Tomorrow's visits",
                 "list": { "from": "visits", "where": "date(startsAt) == today('+1d')", "sort": "startsAt", "line": "=time(startsAt) & ' ' & patient.name" } }] }
},
"jobs": { "rent_late": { "at": "09:00", "run": "rent_late", "where": "not paid and days(due, today()) >= 5" },
          "next_day":  { "at": "17:00", "run": "next_day" } },
"when": { "too_hot": { "on": "ovens.update", "if": "temp > 200 and before.temp <= 200", "run": "too_hot" } }
```

- `tell` is the id of a member, a role (everyone who has it), or an expression that gives an id, such as `=staff.account`, or several, such as `=target.team`, or chooses between such names in quotes. Each person is told once. Telling anyone but the owner asks a person once, when the blueprint changes, because the notice may show them what they cannot read.
- **`once`** tells the same person only once for the same value, however often the job runs. For something that comes back, put the period in: `"=target.id & month(today())"`. A condition that compares with `before` tells only when a line is crossed.
- `list` puts one line for each record into the notice, up to 50, in the order of its own `sort` or that of the collection. With nothing on the list, no notice goes out.
- `"hidden": true` keeps the words off the lock screen. The phone then only says that there is a notice, and shows it after checking that it is them. Use it for health, money and the like.
- A notice is part of the change: when that is refused or only tried, nobody is told. An undo cannot take back what went out, so it lists those notices in `alreadyTold`.
- **On the phone, once:** the person opens `/notify` of the workspace and turns notices on. `messages` has the link in `phones.turnOn`. An iPhone or iPad needs iOS 16.4 and the page on the home screen; the page shows how. The phone must be able to open the workspace, so one that runs only on a computer can tell only that computer.
- A phone that is off gets the notice when it is back, within 3 days. When a notice reaches no phone, the AI finds a note about it, and `messages` shows the text. `retry` sends it again. After 30 in an hour for one person, the rest come as one notice with their titles, at most once an hour.
- A request that waits for a person rings the phones of those who may approve it, without any setup, once they turned notices on. One made in their own conversation, by them or by banto, does not. Several come as one, at most every 10 minutes.
- `preview` lists in `notices` whom an action, or what it sets off, would tell what.

## What runs by itself

Three things set off an action without anyone asking: a time (`jobs`), something that happens in the workspace (`when`) and a notice from another service (`inbox`). Each names one action in `run` and can give it an `input`; a text there that begins with `=` is an expression.
What the action does, its conditions and its `ask` stay in the action, in one place. An `ask` holds here too: nothing happens until a person says yes. To let what runs by itself pass, write it into the condition: `"ask": "actor.role != 'system' and total > 10000"`.

### jobs: at a time

```json
"expire":  { "every": "1h", "run": "cancel_booking", "where": "state == 'requested' and createdAt < now('-2d')" },
"remind":  { "at": "09:00", "days": "mon-fri", "run": "send_reminder", "where": "date(startsAt) == today()", "missed": "2h" },
"fees":    { "at": "09:00", "days": "1", "run": "charge", "where": "active", "input": { "month": "=month(job.due)" }, "missed": "each" },
"closing": { "at": "23:30", "days": "last", "run": "close_month" }
```

- Either `every` (`15m` `1h` `1d`, at least a minute) or `at`, one time of day or a list, in the time zone of the workspace.
- `days` goes with `at`: `mon-fri`, `sat`, `25` (of the month; `31` is the last day of a shorter one), `last`, `last weekday` (Monday to Friday), `2nd tue`, `last fri`, `04-01` (once a year), or a list of these. Every day without it.
- With `where`, the action runs on every record that matches, each on its own, so one refusal does not stop the rest. An action without `on` runs once and takes no `where`.
- `job.due` is the time it was due, also when it runs later. Use it rather than `today()` for what belongs to a period.
- `missed` says what happens with times that passed while Obanto was not running, as on a computer that was off. `"once"`, the usual: one run for all of them, with the latest of the times as `job.due`, and a note says how many there were if it is due once a day or less often. `"each"`: one run for each, oldest first, and a note says so. Choose it when each counts, such as a monthly fee. A length such as `"2h"`: later than that it does not run at all, as for a reminder, and a note says what was left out.
- A job due once a day or less often does not give up at once. When it worked for no record, or something other than a rule stopped it, it is tried again 1 minute, 10 minutes, 1 hour and 6 hours later, and with `"missed": "each"` every 6 hours until the cause is gone. What already went through is not done twice. A note says so, and `retry` with the name of the job runs it at once.
- Nothing looks at the clock every minute. The workspace knows its next time and sleeps until then. On your own computer, jobs run while an AI is connected through `obanto mcp`, or while `obanto serve` runs.

### when: a record changes

```json
"reorder": { "on": "products.update", "if": "before.stock >= 5 and stock < 5", "run": "order_more", "input": { "qty": "=20 - stock" } },
"welcome": { "on": "bookings.create", "run": "count_visit", "id": "=customer" }
```

- `on` is `create`, `update` or `delete` of one collection, or a list. `before` has the fields as they were, so `before.stock >= 5 and stock < 5` is true only as it falls, not at every change below.
- It is part of the same change. Both are saved or neither, `undo` takes both back, and `preview` shows both. If the action is refused or waits for a person, so does the change.
- The action runs on the record that changed. `id` names another. After `delete`, `id` is needed, or an action without `on`.
- It runs whoever made the change, whatever they may do themselves, and however it was written: by hand, by an action or by a job. Only an undo and an import set nothing off (`hooks: true` on an import does). So what must hold, such as that nobody changes what was checked, belongs into `lock` or `rules`. A `when` that sends it back to draft is passed by with an undo.
- It hears of what is written to a record. A `rollup` or `formula` moves without the record being written, so watch the collection it is computed from.
- For one record it runs once per change, however many steps wrote it: `before` is how it was before all of them. When something set off writes to a record made in the same change, that counts as an update from how it was made. Two that set each other off come to an end. New records that set off the next can go on for 10 in a row; more is refused, and nothing is saved.

### when: something else happens

`when` hears more than changes. What an event tells is in `happened`:

| `on` | When | `happened.` |
|---|---|---|
| `customers.export` | Records of the collection go out as a CSV file, or with `obanto export` | `how` (`csv`, `dump`) `from` (the collection asked for) `where` `search` `columns` `rows` (empty with `search`) `reason` `link` `app` |
| `customers.open` | The content of a file goes out that a record of the collection has | `file` `name` `field` `from` `link` `app`. The fields of the record have their names |
| `customers.read_much` | Somebody read as many different records in a day as `tell` says in `reads` of the collection, or was stopped at its `limit` | `member` `name` `ai` `app` `from` (the collection) `records` `limit` `stopped` `day` |
| `ask.decline` | A person declined a request | `change` `what` `collection` `record` `title` (the one record it is about and what it is called, empty when it is about several) `reason` `by` `byName` (who asked) `approver` (whom it waited for, empty when the roles say so) `since` `url` `decidedBy` `note` |
| `ask.wait` | A request still waits, `after` this long | The same, without `decidedBy` and `note` |
| `work.fail` | A job, a message of a hook, a notice in an inbox, or an entry of `when` did not go through | `kind` (`job` `hook` `inbox` `when`) `name` `error` `id` (for `retry`) |
| `member.join` `member.leave` `member.change` | Somebody was added or let back in, was stopped, has other roles. Also when roles begin or end by their `terms` | `member` `name` `kind` (`person`, `agent`) `role` `roles` (with `leave`, those they had) `before` (the roles until then) `by` (`system` when a term did it) |

```json
"late":     { "on": "ask.wait", "after": "3d", "run": "tell_owner", "input": { "text": "=happened.what & ' (' & happened.title & ') for ' & happened.byName & ' still waits'" } },
"trouble":  { "on": "work.fail", "run": "tell_owner", "input": { "text": "=happened.name & ': ' & happened.error" } },
"curious":  { "on": "customers.read_much", "run": "tell_owner", "input": { "text": "=happened.name & ' read ' & happened.records & ' customers today'" } },
"leaves":   { "on": "member.leave", "run": "hand_over", "input": { "from": "=happened.member" } },
"exported": { "on": "customers.export", "run": "log_export", "input": { "by": "=actor.id", "ai": "=actor.kind == 'agent'", "where": "=happened.where", "rows": "=happened.rows", "why": "=happened.reason" } }
```

- One entry has events of one kind, since each kind tells other things. An action with `on` needs an `id`, except with `open`: it runs on the record that has the file.
- **`export` and `open` come before anything goes out.** If the action is refused, nothing goes out, and `obanto export` leaves no file, so a `require` in it can also stop an export. The reason comes with `reason` in `export_csv` and with `-m` on `obanto export` and `obanto deploy`. `actor` is who takes it. The action cannot have an `ask`, because nobody can wait for a person while a file is opened.
- They count when the content is sent, not when a link is made. `actor` is then who made the link, and `happened.link` is true: who opened it, nobody knows. Whoever opens it twice is heard twice. A CSV file with columns such as `customer.name` counts for `customers` too.
- What visitors may open sets off nothing. A film is sent in many parts, and each is heard, so take an opening down once: `"unless": "file == input.file and by == input.by and createdAt > now('-1h')"` in the `create`, with `"index": [["file", "by", "createdAt"]]` on the collection.
- Records read with `find`, in a conversation or by a program, are not an export. For those, give the collection `reads` and listen to `read_much`.
- **All others have already happened.** Their action runs right after, as what runs by itself, and a refusal takes nothing back: it is tried again 1 minute, 10 minutes, 1 hour and 6 hours later, and then a note says so. `messages` lists them under `events`.
- `work.fail` comes once for a job or a hook that goes on failing, and again only after it has worked in between. A job is told of at its first failure, a hook, an inbox and a `when` when they are given up. What fails while telling of a failure is not told of. Notices to phones are not in it.
- `ask.wait` concerns requests made after the entry was written, each once. For a second reminder write a second entry. An action for `ask.` events cannot have an `ask` itself.

**A record of what went out** that nobody can change is a collection with a `lock`, and it can go by itself after a year. Set it up when someone asks for it:

```json
"collections": { "taken": { "lock": { "when": "old != true" }, "fields": { "by": { "type": "member" }, "ai": { "type": "boolean" }, "where": { "type": "text" }, "rows": { "type": "number" }, "why": { "type": "text" }, "old": { "type": "boolean", "locked": true } } } },
"actions": {
  "log_export": { "input": { "by": { "type": "member" }, "ai": { "type": "boolean" }, "where": { "type": "text" }, "rows": { "type": "number" }, "why": { "type": "text" } },
                  "steps": [{ "create": "taken", "set": { "by": "=input.by", "ai": "=input.ai", "where": "=input.where", "rows": "=input.rows", "why": "=input.why" } }] },
  "expire": { "on": "taken", "require": [{ "check": "createdAt < now('-365d')", "message": "Not a year yet" }], "steps": [{ "set": { "old": true } }] },
  "drop":   { "on": "taken", "require": [{ "check": "old", "message": "Not a year yet" }], "steps": [{ "delete": true }] }
},
"jobs": { "expire": { "every": "1d", "run": "expire", "where": "createdAt < now('-365d')" }, "drop": { "every": "1d", "run": "drop", "where": "old" } }
```

Nobody can `undo` what an export or an opening set off, since what went out stays out. Removing or changing such an entry of `when`, its action, or the `lock` of what it writes to asks a person, so an AI cannot switch it off by itself. Give `read` of the collection only to those who are to see it. A condition can hold a name, so what is in `where` is personal data too.

### inbox: another service sends a notice

```json
"stripe": {
  "verify": "stripe", "secret": "$STRIPE_SECRET",
  "if": "type == 'checkout.session.completed'",
  "run": "mark_paid", "id": "=data.object.metadata.booking", "input": { "amount": "=data.object.amount_total" }
},
"line": { "verify": "line", "secret": "$LINE_SECRET", "if": "type == 'message'", "run": "receive_message", "input": { "from": "=source.userId", "text": "=message.text" } }
```

The other service sends to `https://<workspace>/inbox/<name>`. Only what it signed is let in; anything else gets 401 and leaves no trace.

- `verify` is `stripe` `line` `github` `slack` `standard` ([standardwebhooks.com](https://www.standardwebhooks.com), which many follow) `svix` or `obanto` (the hooks of another Obanto). For others, describe it: `{ "header": "X-Signature", "algorithm": "sha256", "encoding": "hex", "prefix": "sha256=", "timestamp": "X-Time", "signed": "{timestamp}.{body}", "id": "X-Id" }`; all but `header` can be left out. If a service cannot sign, `{ "header": "Authorization", "token": true }` compares the header with the secret.
- `secret` is the name of an environment variable, never the value. Set it with `npx wrangler secret put STRIPE_SECRET` on Cloudflare, or in the environment of `obanto serve`. The person does this, so that the secret is in no conversation.
- Expressions use the names in what was sent: `data.object.id`, `items.0.price` for the first of a list. Nobody can check these names beforehand; one that is not there is empty. Look at a real notice in the documentation of the service first.
- `each` runs the action for every item of a list, whose names then go without a prefix; `sent.` has the whole. LINE needs nothing here: `events` is known.
- The same notice twice runs once. It is known by the id the service gives, by `once` (such as `"once": "order.id"`), or else by its content. Where the service does not sign its id, as with GitHub, the same content under another id is turned away with 409.
- A notice is kept before the action runs. If the action is refused, it is tried again 1 minute, 10 minutes, 1 hour and 6 hours later. Then a note says so, and `retry` runs it once the cause is gone. What was in it is deleted as soon as it is dealt with.
- After a long stop, jobs run before the other service has sent its notices again. A job that cancels what is unpaid should leave time for that, such as `createdAt < now('-2d')`, or `"missed": "1h"`, so that it skips the times it slept through.
- Adding or changing an inbox asks a person.

`messages` shows when each job runs next, what went wrong, which record a hook was about, and what came in. `lastRefused` beside an inbox is the last notice it turned away since Obanto started, for example because of a wrong secret.

**Drafts of what is live** need no extra collection or state. `prepare` holds the next version of any record while the current one stays in use, `preview_link` shows it, and `release` switches, also at a set time. If the computer is off then, it happens at the next start, before anything planned for later. If it needs a person and nobody approved it by then, it is prepared again and a note says so. A state such as `draft` is for records that nobody has seen yet.

**Files** stay for 90 days after the last use, so that undo works, and then go by themselves. `"keepFiles": "30d"` or `"forever"`, at the top or on a collection, changes that.

## archive: moving old things out

`archive` at the top moves what is old out of the database, into compressed files where the workspace keeps its files. Without it nothing moves. It is worth it when the database grows large.

```json
"archive": {
  "journal": "365d",
  "records": {
    "lines": { "after": "90d", "when": "invoice != null and invoice.paid" },
    "moves": { "after": "90d" }
  }
}
```

**Old changes** (`journal`) are a good third of what an order takes up. At least 90 days always stay (`"90d"`).

- `history`, `changes`, `undo` and `restore` reach into the archive by themselves, and rights hold there as before. Old changes take a little longer, since a file has to be fetched. Only an import that has moved cannot be undone as a whole any more.
- Taking the setting away stops the moving. What has moved stays where it is and stays readable.

**Records that are done with** (`records`) are for collections that grow with every sale, such as the lines of orders and stock moves. A record moves once nobody has changed it for as long as `after` says (`"30d"` or more) and `when` is true for it. `when` is a condition like that of a role, and may be left out.

- Totals, stock and rules stay exactly as they were. `find`, `get`, `summarize`, actions, jobs, imports and exports find the records as before, only slower: a file has to be fetched. Lists sorted by a date, and conditions on a date or a reference of the record itself (`day >= '2026-04-01'`, `order == '…'`), need few files. A question that needs more than 80 files is refused with the advice to ask for a shorter time.
- Whoever changes such a record has it back in the database, and it moves again later. Taking a collection out of `records` brings all of its records back, little by little.
- Only a collection that nothing refers to can move, so the lines but not the orders. It also cannot have `unique`, `noOverlap`, `single`, `search`, `similar`, a markdown field, a reference with `match` or `lock`, and no `min` or `max` total may look at it. `apply` says what stands in the way, and later refuses a change to the blueprint that would.
- Set it for the few collections with the most records. For small ones it gains nothing.

Both move in small batches in the background, and each file is read back and compared before anything is deleted here. `purge` erases from the archive too, and `obanto rewind` works as before. Once something has moved, the workspace cannot go back to a version of Obanto that does not know the archive: 0.24.0 for old changes, 0.25.0 for records.

## apps: signing in to apps made elsewhere

An app that someone builds outside Obanto, such as a dashboard on a server or Worker of its own, can leave its sign-in to the workspace. Nobody gets another password, and whoever is stopped here is out there too.

```json
"apps": {
  "sales": {
    "label": "Sales board",
    "returns": ["https://sales.example.com/callback"],
    "roles": ["sales", "sales_head"],
    "work": true,
    "stay": "12h"
  }
}
```

- `returns` lists the full addresses people go back to after signing in. Nothing is sent anywhere else.
- `roles` says who may sign in, besides the owner. Without it, every person who is a member.
- `work: true` lets the app read and write records and run actions, with the rights of whoever signed in and nothing beyond. An `ask` holds there too, and the app cannot approve. The blueprint, members, keys and undo are closed to it, also when the owner signed in. Without `work`, the app only hears the name and the roles.
- `stay` is how long one sign-in lasts, `1d` unless set, `90d` at most.
- People show their device (Face ID, a fingerprint) at each sign-in. A key does not do, since an AI may hold it.
- Removing the app, or a role from it, throws people out at once. So does stopping a member. `revoke_key` ends one sign-in.
- The journal says who changed something and in which app (`via`).

How the app does it: [Sign-in for your own app](rest.md#sign-in-for-your-own-app).

## Changing it

1. Give `plan` a `patch` with only what changes. `null` removes.
2. `links` says how many references with a new or changed `match` find a record, and `closed` how many records a new or changed `lock` closes or opens. They keep what they show at that moment. A new formula changes nothing in what is closed, and `notes` says how many records that are. `misfits` counts existing records that do not fit. That does not stop the change. A value of another kind, or in another form, such as a day in a field that now takes a moment, stays as it is, and conditions and sums miss it, until someone writes it again. A record that breaks a new rule, `unique` or `noOverlap` can be changed in everything else, but not made worse. In a collection of more than 5,000 records, the newest are looked at.
3. `apply` it. Adding and changing fields, rules and actions goes straight through. Only these ask a person:
   - giving a role more, or opening `public`. Adding any other new role goes through
   - a formula, sum, answer or notice that shows someone a stored field they may not read. Computed fields are worked out with the rights of the blueprint, so this shows as much as the right to read it. Other numbers in a condition that is there already go through
   - a change of a `lock` or a formula by which records that are closed would open, or show something else
   - loosening `agentLimit` `session` `sessionMax`, keeping files for less (`keepFiles`), or removing `faceId`
   - taking `reads` away, a higher `limit` or `tell` in it, or a shorter `keep`
   - an `erase`, or one that takes more or sooner than before. Also what its condition is computed from
   - adding or changing `hooks`, `inbox` or `apps`
   - changing an action that has `ask`, or the `locked` fields only it writes, so that nothing slips past. Adding an `ask` or making one stricter (`> 50` to `> 30`, or `old condition or new condition`) goes through

- **Who sees a new field?** Say it in the same call: `{ "patch": { "collections": { "orders": { "fields": { "note": { "type": "text" } } } } }, "show": { "orders.note": ["staff", "public"] } }`. For a role that only fills in a form, `show` adds it to the form. Without `show`, `notShown` in the answer names the roles that work with the collection and do not see it. If you do not know whether they should, ask the person. Showing a field in the change that adds it asks nobody, and neither does giving a role a collection made in the same change, unless its `where` goes by a field the role may not read: which records come out would tell what is in it. Comparing with `actor.id`, as in `driver.account == actor.id`, tells only what is one's own, and asks nobody. Later it does, as giving a role more. Opening a collection to `public` always asks.
- A role sent again with `true` gets the fields of now, those added since included.
- To rename, use `rename`: `{ "rename": { "customers.tel": "phone" } }`. The values and the journal follow, and so does every place that names the field by itself, such as `sort`, `title`, `unique`, `set` and what roles read. Fix the old name in expressions in the same `patch`.
- A removed field goes out of what the roles read by itself. Values of a removed field or collection are kept. Put it back and they are there. `{ "revision": 3 }` goes back to an earlier blueprint.

## Trying it first: a trial

`plan` tells what a change does to the records of now. How people get on with it shows only when they work with it for some days. For a change of how they work, such as an approval in two steps, make a copy of the whole workspace and change the rules there. Offer it when someone is unsure about such a change, not for a new field.

1. `start_trial` with `days` (30 unless set, 90 at most). 100,000 records take about 10 seconds, and everybody goes on working meanwhile.
2. `in_trial` runs any operation or action in the copy: `{ "op": "apply", "input": { "patch": {…} } }`, then `{ "op": "send_quote", "input": { "id": "…" } }`. Begin with `{ "op": "describe" }`. Everything else goes on concerning the real workspace. When you tell people what you did, say that it was in the trial. A program sends to `/trial/api/<operation>` instead of `/api/<operation>`, the command line takes `--trial`.
3. `in_trial` without `op` lists what the copy has changed of the blueprint. `plan` with `fromTrial: true` shows what it would do to the real records.
4. `apply` with `fromTrial: true` takes the rules over, like any other change: what needs a person asks one. `end_trial` throws the copy away. Try that with `preview: true` first, since it names what was not taken over.

- **Only the blueprint comes over.** Records made or changed in the copy stay there, and so do roles given to members. The real records never change by a trial.
- **Nothing leaves the copy.** Messages to `hooks` and notices to phones are kept back; `messages` in the copy shows what would have been sent. `jobs` and `when` run there. Keys, invitations, exports, imports and links to files are not to be had there.
- **Everybody is who they are here**, with the same key, device and AI. Someone who gets another role here gets it there too. To try another role, use `save_member` in the copy. A request there has a page of its own that says it is a trial.
- **The contents are real.** To let more people look, leave fields out: `"blank": ["customers.name", "customers.phone"]`. A text becomes the name of the field and a number, such as `Name 12`. Anything else is empty, and names of files go too. It happens before anything is copied. A field that is `required` can be left out only when it is a text without `pattern`.
- What `purge` or `erase` takes out here goes from the copy as well, and what somebody reads there counts toward the `limit` of `reads` here.
- When both changed the blueprint, they come together. Where both changed the same thing differently, `apply` refuses and `details` has both. Decide which is meant, make it so in the copy, and try again.
- Records in the `archive` and the contents of files stay out. Totals count archived records all the same.
- There is one trial at a time. It ends by itself when its time is up, and the copy goes with it. Three days before, a note says so if rules would be lost. `start_trial` with `days` moves the end.
