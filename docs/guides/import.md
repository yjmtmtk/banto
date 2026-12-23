# Bring records in

For: a spreadsheet, a CSV file, another system, or a pile of paper.

1. **Look at all of it first.** Column names, how many rows, empty cells, dates as text, the same customer written in three ways. Tell the person what you found in two sentences.
2. **Shape.** One collection for each kind of thing, not one for each sheet. A name that repeats in many rows (a customer, a product) becomes its own collection with a `ref`. Totals and balances are not imported: they are computed. Compare them with the old totals at the end.
3. Give each collection something `unique` that the old system knew it by, such as a code. If there is none, add a field `oldId`. That makes a second try safe.
4. **Order.** What others refer to goes first. Read its ids back with `find`, then put them into the `ref` fields.
5. **Send** with `create` and `records`, up to 500 in one call, each with a `requestId` such as `customers-1`. First try 5 rows with `preview: true`. One wrong row stops its whole call and says which it was (`Item 12: …`): fix the row, or ask if you cannot know.
6. Dates: `2026-12-23`. Times without an offset are read in the workspace's time zone.
7. **Check.** `summarize` with `count()` and `sum(…)`, against the old numbers. Say what did not come over.

An AI without a limit in its role can make 1,000 writes an hour. A call with 500 records is one.

A site from femtocms moves with `femtocms export`, then `banto import <folder> --owner`. Another Banto workspace moves with `banto export` and `banto import`. For large files use `upload_link`, or `banto upload`.
