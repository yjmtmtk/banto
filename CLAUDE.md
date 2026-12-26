# Developing Obanto

This is for changing the engine. To set up or use a workspace, follow "For the AI" in README.md instead, and work in the folder of the workspace.

- How to write a blueprint: docs/blueprint.md. Why it is built this way: docs/design.md.
- Leave out what loses its meaning as AIs get smarter and faster, such as ready-made screens. Build what gets better as AIs get better, such as rules that hold, confirmations, the journal and undo. Ask this of every addition ("What gets built" in docs/design.md).
- Add no runtime dependencies. Node runs the TypeScript by stripping types, so no enums and no parameter properties.
- Every write goes through `Workspace.write()`, every read through `Workspace.select()`. Do not check permissions anywhere else.
- Expressions only become SQL. Do not add an evaluator in JavaScript.
- To add an operation, add one entry to the table in src/ops.ts. HTTP, MCP and the CLI pick it up.
- The core (files directly in src/) knows no particular use, such as websites. Sites and apps are made outside and use the API. There are no plugins.
- src/workspace.ts must not import node: modules that Workers lacks.
- After changing web/, docs/blueprint.md, docs/rest.md or docs/guides/, run `npm run assets`.
- Markdown is turned into HTML by the Rust crate in md2html/ (see its README). The built src/md2html.wasm is in the repository, so nobody needs Rust to use Obanto. After changing the crate, run `cargo test` in it, then `npm run md2html`. `npm run md2html -- --check` tells whether the file is what the source builds.
- Keep it fast. One operation asks the database few times, never once per row, and reads no growing table from end to end. test/speed.test.ts checks this with query plans; add new operations there. Measure at 100,000 rows. Add an index only when a measurement shows it pays. Background work goes in small batches. Never trade permission checks or the journal for speed.
- Fix causes, not places. When something is wrong, look for the same cause elsewhere, repair it where it is decided, and add a test that would find the next one by itself.
- Some things are decided in one place, and only there:
  - What a change is: `tx.entries`, one per record, from what it was to what it is. The preview, the journal, undo, hooks, `when` and requests read it. Never work out "the change" again.
  - What counts as a change: `isChange()` in src/change.ts. What came and went, or ends as it was, is none, so nobody is asked and no version is made.
  - How a change stands that did not end with its call, and which state may follow which: src/changes.ts. `move()` is the only one that changes a state. What carries one out, whoever began it: `perform()` in src/requests.ts, and whether it is what the person saw: `assertSame()` there, called by `concluded()`.
  - That nothing is saved over an open confirmation: `commit()`. Work that goes on in batches has to ask before it begins.
  - What a visitor hears of a refusal: `call()` in src/ops.ts.
  - What a record is called: `titlesOf()`.
  - Which ways to write a word are the same for a search: `fold()` in src/fold.ts. When it or `keyOf()` there changes, raise `FOLDED`, and every workspace reads its records in again. Any piece of a text must stay a piece of what `fold()` makes of the text.
  - What is kept beside a record so that it is found: `spell()` in src/search.ts, in the column `plain`. Whatever writes `data` past `put()` writes that too.
  - Which records look like one that is there, and who hears of it: `pairs()` in src/similar.ts.
  - What a reader sees of a change: `glimpse()`.
  - What a role may do with a collection, and whether it runs an action: `grantOf()` and `runOf()` in src/rights.ts. Never read `can` or `run` of a role elsewhere.
  - Which roles somebody has: `rolesOf()` in src/actors.ts. `actor.role` is only the first one, and is asked alone only about owner and banto.
  - When a role of a member begins and ends: src/terms.ts. `member()` in src/people.ts gives the roles somebody has at this moment, and `among()` there finds the people of a role. Never read `role`, `roles` or `terms` of the table members elsewhere.
  - How several roles come together: what is seen of a record in `sightOf()` in src/rights.ts, which `select()` and expressions of a caller go by; what is written in `fitting()`, `writable()` and `enforce()` in src/workspace.ts, one role for the whole change; what takes two rights at once in `within()` in src/actors.ts. `readable()` names fields that show somewhere, `sees()` those of one record.
  - Who may sign in to an app made elsewhere: `mayEnter()` in src/people.ts. It is asked again with every request. What such an app may do here: `OUTSIDE` in src/ops.ts.
  - What `true` of a role stands for: `writtenOut()` in src/rights.ts when a blueprint is read, `spelledOut()` in src/reach.ts when one is saved.
  - Whether a refusal may quote its condition: `quotes()` in src/workspace.ts. Whatever new refuses by an expression asks it.
  - Whether two values say the same: `alike()` in src/json.ts.
  - Which fields reach someone who may not read them: `reaches()` in src/reach.ts. Whatever new comes out to people, or leaves the workspace, is added there.
  - What an expression depends on, the fields and the time zone: compiling says so (`Scope.reads`, `Scope.zoned`). Never look for words in its text.
  - How long a question may take: `limitWork()` in src/workspace.ts. What one of a visitor took: `asked()` there.
  - What waits until a change is complete, such as notices and the confirmations of a role: `tx.last`. Answers are functions, called at the very end.
  - What a trial is and what passes between a workspace and its copy: src/trial.ts for the real one, src/copy.ts for the copy, src/hear.ts for what the copy does when spoken to. Whatever can leave a workspace asks `copy.about` or stands in `REAL_ONLY` in src/ops.ts. Whatever erases for good calls `trial.erases()`. How two changes of a blueprint come together: src/merge.ts.
  - How a workspace moves into an empty one, and that nothing of it counts before its last part: src/arrival.ts. A system table that would make a workspace of it by itself goes into `WAITING` there.
  - What comes along when the whole database goes back to an earlier moment: src/rewind.ts. A new table must be put in `ACCESS` or `GOES_BACK`.
  - Where copies of a record's words are: `COPIES` in src/schema.ts. `purge` goes through it, and a new table must be put there or in `NO_COPIES`.
  - What kind of value an expression gives (a day, a moment, yes or no): `kindOf()` in src/expr.ts. How a number comes out: `tidy()` there.
  - Which records a reference with `match` concerns, and what it finds: src/links.ts. What a change looks like without the links that only followed: `writtenIn()` there. Whether nobody writes a field: `isComputed()`, `isFound()` and `isOpen()` in src/types.ts.
  - What is closed, and what it goes on showing: src/locks.ts, in the column `kept`. Which computed fields stay: `staysOf()` in src/expr.ts, from what compiling says. Whoever writes needs no check for it: `judge()` sees every change in `settle()`.
  - What of the journal is in the archive, and how it is read, written and erased there: src/stacks.ts. Whatever reads old entries asks `along()` or `whole()` there, never `journal` alone.
  - Which records may go to the archive, which files a question needs, and how records come back: src/cold.ts. Whatever reads records asks through `reach()` there, whatever writes them calls `back()` first. Whoever calls the workspace from outside does it inside `reaching()` in src/stacks.ts.
  - What undo does with a record: `weigh()` and `putBack()` in src/past.ts. Whether what others changed since stands in the way of a change: `inTheWay()` in src/since.ts. How somebody hears of it: `told()` there.
  - What else than a change can set off an action, and what it tells: `KINDS` in src/events.ts. Whatever happens says so there with `happened()`, in the transaction it happens in; whatever sends records or a file out asks `exporting()` or `opening()` before. A new event is an entry in that table and one call.
  - Who read what, and when it is enough: src/reads.ts. Whatever hands out what is in a record says which with `gave()`, `handed()` or `showed()` there; what only looks runs in `aside()`. `during()` counts, around every operation in src/ops.ts.
  - How something leaves everything that has its words, whole records or some fields: `erase()` in src/eraser.ts. Which records go by themselves and when: src/expiry.ts. Whether a rule takes more than before: `erasesMore()` there.
  - Whether a rule that was broken before may stay broken: `measure()` in src/worse.ts, from the parts `demandOf()` in src/expr.ts gives. Whatever opens a transaction that may end so goes through `bearing()` in src/workspace.ts, which runs it again.
  - Which totals are kept as records are written, and which are counted when read: `keptOf()` in src/expr.ts. src/totals.ts keeps them, with triggers, so nothing that writes has to think of them.
  - Which fields have a column beside the JSON of a record: `columnsOf()` in src/expr.ts. How a field is read: `column()` there. Never write `json_extract(data, …)` for one. SQLite makes the columns from `data` (src/tables.ts), so whoever writes, writes `data` only.
  - What a field is called in names of the database: `dbName()` in src/expr.ts, since SQLite does not tell `state` and `State` apart. Indexes get theirs in `createCollections()`.
  - What `plan` says: it is `apply`, taken back.
  - What SQLite computes once and what stays below the limits of a Durable Object: `Frame` in src/expr.ts. A value needed twice, or too high, becomes a column of a row below; `computeAll()` shares them between several values of a record. Names go by how deep they stand, so what computes the same reads the same. Never write a long piece of SQL out twice yourself. test/helpers.ts holds every statement of every test to those limits, and asks each again without indexes: the answer has to be the same.
- src/workspace.ts holds what cannot be taken apart: permissions, reading, the transaction, requests. Everything else is a part in a file of its own (the list is under "Shape" in docs/design.md). A part says in an interface what it needs of the workspace, and gets it from `own` in src/workspace.ts. Do the same with what is new.
- What people type on the command line: src/args.ts. How it reaches a workspace: src/connect.ts. A new command is one function and one entry in a table of src/cli.ts.
- These tests look for faults nobody thought of. Run them longer after a change to what they cover: `RANDOM=2000 node --test test/random.test.ts` (made-up workspaces), `REACH=100000 … test/reach.test.ts` (hidden fields through every operation), `ZONES=all … test/zones.test.ts` (clocks); `DEEP=2000 … test/deep.test.ts` (computed fields on computed fields); `TOTALS=500 … test/totals.test.ts` (kept totals); `LINKS=500 … test/links.test.ts` (references with `match`); `LOCKS=300 … test/lock.test.ts` (closed records); `COLD=48 … test/cold.test.ts` (records in the archive); `SHOWN=2000 … test/shown.test.ts` (who sees what as fields come and go); `STATES=2000 … test/states.test.ts` (approving, planning and taking back in any order); `ROLES=2000 … test/roles.test.ts` (several roles against each one alone); `READS=6000 … test/reads.test.ts` (whatever shows a record has it written down); `TERMS=2000 … test/terms.test.ts` (roles that begin and end); `ERASE=600 … test/erase.test.ts` (what is due leaves no word, whatever happened before); test/forget.test.ts looks for what a purge leaves behind.
- Check with `npm run check` and `npm test`.

## Releases

- People upgrade from version to version with `obanto upgrade`. A version is the commit on main that raises VERSION in src/version.ts, so what comes after it reaches them with the next one.
- To release: have everything tested on main, then in one last commit raise the version in src/version.ts, package.json and package-lock.json, and add what changed for people to CHANGELOG.md and docs/ja/changelog.md. Push.
- Raise FORMAT in src/version.ts only when an earlier engine could not work with the data any more, and then above MOVED, which a workspace gets by using the archive. After that nobody can go back, so prefer additions an earlier engine ignores.

## Language

- Code, comments, errors, the CLI, and everything an AI reads are in English.
- Whatever a person reads on a page, in a confirmation or on a form comes from src/messages.ts, in English and Japanese. Labels in a blueprint stay as the workspace wrote them.
- During development every document also exists in Japanese: docs/ja/ and README.ja.md. Change both together. Presets come in both too: blueprints/ and blueprints/ja/.
