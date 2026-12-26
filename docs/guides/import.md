# Bring records in

For: a spreadsheet, a CSV file, another system, or a pile of paper.

1. **Get it as CSV.** Excel and most systems save one, in any encoding: UTF-8, Shift_JIS or UTF-16. One sheet is one file. Send it with `upload_link` (the person chooses it on their phone or computer) and find its id with `files`. From the command line, give the path instead of an id. Never read the rows and send them yourself: it is slow, and rows get lost.
2. **Look.** `read_csv` returns the headings, 5 rows, the number of rows, and the choices of columns with few different values. If there is a title above the headings, pass `header` with the number of the line they are on. Tell the person what you found in two sentences.
3. **Shape.** One collection for each kind of thing, not one for each sheet. A name that repeats in many rows (a customer, a product) becomes its own collection with a `ref`. Totals and balances are not imported: they are computed. Give each collection a field with `unique: true` that the old system knew it by, such as a code. That makes a second try safe. For people and companies, name `similar` fields such as name and phone: old lists have the same one twice.
4. **Order.** What others refer to goes first. Locked fields, such as the states of old orders, can be filled in new records: leave out `key`. A person is asked once.
5. **Try.** `import_csv` with `preview: true`. Read `problems`: each has the line in the file, the column, the value and what is wrong. A problem that many rows share is listed once, with `rows`. Correct `columns` or the blueprint yourself. `similar` has the rows that look like a record that was there. Rows that are alike within the file show only in the import itself. If the file is wrong, show the person the lines and ask.
6. **Bring it in**, with a `reason`. If `state` is `running`, it goes on by itself: call `changes` with `change` and `wait: 45` until it is `done`.
7. **Check.** `summarize` with `count()` and `sum(…)`, against the old numbers. Say what did not come over. If something is wrong, `undo` with its `change` takes back all of it.

```json
{
  "file": "file_…", "collection": "orders", "key": "number",
  "columns": { "Order no.": "number", "Customer no.": "customer.code", "Amount": "amount", "Date": "orderedOn" },
  "data": { "source": "old system" }
}
```

- `columns` says which column goes to which field. Without it, headings that are the name or label of a field are used, and the answer says which. A column without a heading, or with one that appears twice, is `#3`, by its place.
- `customer.code` finds the customer by its code, so nobody handles ids. A field without `unique: true` also works, such as `customer.name`, in a collection of up to 10,000 records, if only one record has that value.
- `key` updates the records that exist and creates the others. Without it, every row creates one. A row that says what is already there changes nothing. `create: false` only updates. `key: "id"` takes back in what `export_csv` gave out.
- Several values in one cell, for a field with `multiple`, are separated by `;` `、` or a line break. Anything else, such as `A・B`, is one name.
- An empty cell changes nothing. `clear: true` empties the field.
- `skip: true` brings in the rows that fit and lists the others. Ask the person first.

**What it reads.** `1,200円` `¥1,200` `△500` `(500)` as numbers. `2026/12/23` `2026年12月23日` `令和8年12月23日` `R8.12.23` `20261223` `23 Dec 2026` as dates. `yes` `はい` `○` `1` as true. A select by its value or its label. Zeros in front stay in a text field, so phone numbers and codes are text. What could mean two things does not fit until you say which: `1/2/2026` needs `dates`, `1.200,50` needs `decimal: ","`.

**How it runs.** Every row is tried by all rules and permissions, and taken back. Only when all fit are they written, 200 at a time, and others go on working in between. So for a few seconds people see a part of a large file. It is still one change: one `undo` takes all of it back, and if something stops it halfway, it takes itself back. 100,000 rows take about 15 seconds.

- One import counts as one write for every 500 rows, against the limit of the role or the 1,000 an hour of an AI.
- The trial takes every 200 rows back, so a row that needs one far above it, such as stock that came in earlier in the file, cannot be judged there. `preview` lists such rows in `unsure`. The import itself goes in the order of the file and decides.
- When a row needs a person, one request covers the whole file.
- Hooks stay silent, so that nobody gets 10,000 messages, and `when` sets nothing off. `hooks: true` does both.
- After others changed in some of the records what the import wrote, `undo` refuses. `leaveChanged: true` takes back the rest. With `preview: true` it first says how many come back, how many stay and why, such as records that others refer to. Of more than 5,000 it tries the newest 5,000 and says so.
- A file can have 500,000 rows and 200 MB. The uploaded file goes away by itself after 7 days.

**Without a CSV file**, from paper or a chat, use `create` with `records`, up to 500 in one call, each call with a `requestId`.

**The other way.** `export_csv` makes a link to a file for Excel, with the headings and fields you choose and only what you may read. Give a `reason`: the workspace may take down who exported what. A text that Excel would run as a formula gets a `'` in front, and it goes away when the file is read here again. Excel drops zeros in front when it opens a CSV file with a double click. To keep them, open it with Data > From Text/CSV and set those columns to Text.

**A whole site, or an app**, from its folder, an export or its database. There is no program for each system: you read what is there and write a short script that sends it.

1. Read the content where it really is. It may be in a database or a service and not in the folder. Then have it exported first.
2. Shape: one collection for each kind of page or list, with `slug` (`unique`), `state` and `publishedAt` for what has drafts, and a field of your own for the day something was written, since `createdAt` is the day it came here. What was public before is what `public` may read now, drafts left out.
3. Files before texts: `obanto upload` each and keep a list from old address to new id. Put the id into file fields, and `/files/<id>` into texts in the place of the old address.
4. Records with `create`, 500 at a time, what others refer to first. Records that refer to each other are filled in with `update` afterwards. A `requestId` for each call makes a second run safe.
5. Pages of the new site keep their old addresses, so links from outside go on working. See the guide `rest`, "A website".
6. Compare the counts for each kind, and open a few pages beside the old ones. People and keys do not come over: invite them.

Another Obanto workspace moves with `obanto export` and `obanto import`.
