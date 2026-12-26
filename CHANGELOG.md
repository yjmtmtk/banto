# Changes

[日本語](docs/ja/changelog.md)

`obanto upgrade` shows what is new here and brings Obanto up to date.

## 0.45.2

2026-12-26

- **Giving a role only its own records asks nobody.** A new collection with `"where": "driver.account == actor.id"` used to ask a person when the role could not read `account`.
- The note about a new field with a default says when a confirmation goes by that field, because the records that exist are empty there and would ask every time.
- When a planned change could not be released because the planner lacks a role for a while, the note says from which day they have it again.

## 0.45.1

2026-12-26

- **A request of somebody who is away for a while is no longer lost when it is approved meanwhile.** It goes on waiting, and whoever approves reads from which day it can be done. Declining works at any time.
- `save_member` takes `terms` as `members` shows them, also when all of them are over.
- The guide says that whoever approves sees all of a change, that `notices` with `as` is for the owner and banto, and that what was checked is guarded with `lock` or `rules`, since an undo sets off no `when`.

## 0.45.0

2026-12-26

- **A role can hold with a gap, for somebody who is away and comes back**: `"terms": { "support": [{ "until": "2027-05-31" }, { "from": "2027-09-01" }] }`. Nobody has to remember to take it away or to give it back.
- When `apply` waits for a person, the answer has the same `notes` as `plan`, such as that an `approver` does not exist.
- The owner and banto see in `notices` who would be told when they try something with `as`.
- The guide says that an action does what its steps say, whatever `can` of the role says, and how to limit it. Worth a look if an action takes something as `input` that decides whose record it writes, such as a shop. It also shows how two people approve in turn.

## 0.44.5

2026-12-26

- **After a move with `obanto deploy` or `import`, a CSV import can be taken back as before**: in small steps, however large it is, leaving what others changed since. Before, the new workspace took it for one ordinary change, which was all or nothing and slow for a large file. This holds for workspaces that moved already, too.
- An import that is still going on when the workspace moves ends in the new one with nothing left of it, and says so. Where it came from it goes on.

## 0.44.4

2026-12-26

- **An `obanto export` that is refused or breaks off no longer leaves half a file, and no longer destroys the one that was there.** The new file takes its place only once it is complete. The same for `obanto export-csv --out`.
- A preview says once that a change also reaches records the reader may not see. Before, it had one line for each, which told how many there are.
- The guide says more clearly what `reads` counts: a list of nothing but names counts every record in it.

## 0.44.3

2026-12-26

- **The page behind a preview link no longer shows a hidden value as the name of a record.** Where an action that waits for approval writes the field a record is called by from a field the asker may not read, the page showed the new name. It shows the present one. A record that is only planned is now shown by its name instead of its id.
- `ask.wait` and `ask.decline` say which record a request is about: `happened.collection`, `happened.record` and `happened.title`. A notice can name the customer, not only the action.
- `obanto export` and `obanto deploy` pass on a reason with `-m`, for a workspace whose `when` on `export` asks for one. Before, such a workspace could not be exported at all.

## 0.44.2

2026-12-26

- **While a change waits for a person, whoever asked no longer sees what comes out of fields they may not read.** `preview` showed them the values the change would bring out, in computed fields, in the answer of an action and in fields its steps fill in. So anyone who might ask could read them without anybody agreeing. This concerns workspaces where an action with `ask` shows something of a hidden field. Everything they could work out themselves is shown as before.
- **`undo` no longer deletes a record that was closed as it was made** (`lock`), such as a bill that is dated from the start. Open it first, then delete it. An import that brought in closed records still goes back as a whole.
- A reference with `match` that compares only with a fixed value, such as `"name == 'Quotes'"`, now finds its record for new records too.
- `approver` and `tell` can choose between roles in an expression: `"=if(target.amount > 1000000, 'owner', 'sales_head')"`. A role named there was taken for nobody before, so only the owner could approve. A name that is nobody's is told in `plan` and `apply`.
- A record whose fields were erased does not wait to be erased again because something else in it changes.
- An export file that breaks off is refused with a clear message.

## 0.44.1

2026-12-26

- **A large workspace can move again.** `obanto import` stopped at 64 MB, about 70,000 records with their journal, and `obanto deploy` with it. It now goes over in parts, and nothing of it counts until the last one is there: 120,000 records take 15 seconds. When it breaks off, run it again. Files exported by earlier versions work too.
- What `obanto export` writes from now on can be read by this version and later ones only.

## 0.44.0

2026-12-26

- Changed rules can be tried first: `start_trial` makes a copy of the whole workspace, in which people and AIs work for some days with `in_trial` (`--trial` on the command line, `/trial/api/<operation>` over HTTP). `apply` with `fromTrial: true` takes over only the changed blueprint, `end_trial` throws the copy away. Real records never change by it, and nothing leaves the copy: no message, no notice. See [Trying it first](docs/blueprint.md#trying-it-first-a-trial).
- `blank` leaves the contents of fields out of the copy, such as names and phone numbers. What is erased for good goes from the copy too, and what is read there counts toward the limit of `reads`.
- The names `start_trial`, `in_trial` and `end_trial` are operations now, so an action cannot have them.
- **Before you go back to 0.43.0:** end the trial with `end_trial`. The earlier version does not know the copy and would leave it lying there.

## 0.43.0

2026-12-26

- Search finds a word however it is written: `ﾔﾏﾀﾞ` finds `ヤマダ`, `山田商店` finds `山田 商店`, `渡辺` finds `渡邊`, `cafe` finds `Café`, and `0312345678` finds `03-1234-5678`. Whatever was found before is found still.
- A collection can say when a new record looks like one that is there: `"similar": ["name", "phone"]`. The answer names the record it looks like and the fields. Nothing is held up and nobody is asked, and only what the writer may read is named. `import_csv` says it for the rows of a file. See [What looks like something that is there](docs/blueprint.md#what-looks-like-something-that-is-there-similar).
- After the upgrade, records that are there are read in once, in small steps in the background: about 3 seconds for 100,000. Until then they are found as they are written.
- **Before you go back to 0.42.0:** take `similar` out of the blueprint. With it the earlier version still reads and writes records, but refuses changes to the blueprint. Search needs nothing.

## 0.42.0

2026-12-26

- A role of a member can hold for a time only: `save_member` and `invite` take `terms`, such as `{"support": {"until": "2027-03-31"}}`, also with `from`. It ends at that moment, with nothing running for it. Whoever has no other role is out, with all keys, devices, AIs and sign-ins, until a role holds again. See [Several roles, and groups](docs/blueprint.md#several-roles-and-groups).
- Somebody who starts later can be invited and register their device before their first day.
- `member.join`, `member.leave` and `member.change` in `when` hear of roles that begin or end by themselves too, and the journal has a line for it. With `member.leave`, `roles` are now those the person had.
- `members` shows as `role` and `roles` what holds now. `role` is null for somebody whose roles have ended or have yet to begin.
- Whoever may not come in now is told so on the page, no longer that their device is not registered.
- Going back to 0.41.0 gives nobody more: it finds only the roles without a beginning or an end.

## 0.41.0

2026-12-26

- Personal data goes by itself when its time is up: `"erase": { "when": "leftOn < add(today(), -60, 'months')" }` on a collection. Every day Obanto erases for good what the condition has held for 7 days (`wait`), out of the journal, earlier versions, files and the archive too. With `fields` only some fields are emptied and the figures stay. `"deleted": "30d"` erases what was deleted that long ago. See [What goes by itself when its time is up](docs/blueprint.md#what-goes-by-itself-when-its-time-is-up-erase).
- A person agrees once, when such a rule is set or reaches further, and sees how many records it concerns now and when the first go.
- The new operation `erasures` tells what waits, and what stays because other records refer to it.
- `purge` of records in the archive also erases what the list of archived files kept of them, the smallest and largest values of a file.
- Repaired: after `obanto rewind`, jobs, retries and other work that begins by itself could stay asleep for good. Workspaces where that happened wake up with the next request.
- **Before you go back to 0.40.0:** take `erase` out of the blueprint. With it the earlier version refuses changes to the blueprint, and erases nothing.

## 0.40.0

2026-12-26

- A collection can write down who reads what, and say when it is enough: `"reads": { "limit": { "*": 300, "banto": 2000 }, "tell": 100 }`. An AI that would read more different records of it in a day is refused, before anything is shown. Totals do not count, and what was read that day can be read again. See [Who reads, and how much is enough](docs/blueprint.md#who-reads-and-how-much-is-enough-reads).
- The new operation `reads` tells who read a record, and who read how much on which day.
- `when` hears of somebody who reads much, with `customers.read_much`.
- Collections without `reads` remember nothing and are as fast as before.
- **Before you go back to 0.39.0:** take `reads` out of the blueprint. With it the earlier version still reads and writes records, but refuses changes to the blueprint.

## 0.39.0

2026-12-26

**Banto is now called Obanto** (大番頭, the chief clerk). What it does has not changed. The old names are not kept, so an existing workspace does not come along by `banto upgrade`.

- The command is `obanto`, the settings begin with `OBANTO_`, the headers of hooks with `Obanto-` (an inbox reads them with `"verify": "obanto"`), and the folder of a workspace is `.obanto`. Logins are kept in `~/.config/obanto`.
- The AI that runs a workspace still has the role `banto` (番頭), so blueprints and records stay as they are.
- On Cloudflare the class is `ObantoWorkspace` and the binding `WORKSPACE`. Data kept under the names before is not found under these, so do not deploy over an earlier Worker.
- **To move a workspace:** make a file with the earlier version, `banto export workspace.json --owner`. In an empty folder, run `obanto init` or `obanto deploy`, then `obanto import workspace.json --owner`. Devices, AIs, apps and logins have to be connected again, and settings kept as secrets set again. Then stop the earlier one, or its jobs and hooks run twice.

## 0.38.0

2026-12-26

- `when` hears more than changes to records: exports and opened files (`customers.export`, `customers.open`), a request that was declined or has waited too long (`ask.decline`, `ask.wait`), work that failed (`work.fail`), and members who join, leave or get other roles (`member.join`, `member.leave`, `member.change`). Each runs an ordinary action, so you decide what is written down and who is told. See [when: something else happens](docs/blueprint.md#when-something-else-happens).
- What an export or an opened file sets off runs first. If its action is refused, nothing goes out. Nobody can undo what it wrote down, and an AI cannot switch it off without asking a person.
- `export_csv` takes a `reason`.
- Repaired: on Cloudflare, jobs, messages and new tries were put off for as long as a workspace was asked more than once a second.
- Links to single files made before the upgrade stop working. They last 15 minutes to 4 hours anyway; make a new one.
- **Before you go back to 0.37.0:** take the new kinds of entries out of `when`. With them the earlier version still reads and writes records, but refuses changes to the blueprint.

## 0.37.0

2026-12-26

- A member can have several roles, and a group such as a committee is a role too. `save_member` and `invite` take `roles`, the main one first. Of each record people see what one of their roles shows of it, and a change needs one role that allows all of it. See [Several roles, and groups](docs/blueprint.md#several-roles-and-groups).
- A `member` field takes `"multiple": true`, for the people of a project or the several in charge.
- `approver` can stand for several people, any one of whom approves, and `tell` reaches each of them once.
- Apps that sign in with Banto hear every role, in `roles`.
- Repaired: after a field was changed to hold several values, counting by it or asking with `has()` could fail until the older records were written anew. They count as one value now.
- Going back to 0.36.0 works. There each member has only the first of their roles.

## 0.36.0

2026-12-26

- There is no dashboard any more, and no shortcuts. For daily work without an AI, have an AI build an app that signs in with Banto. See [Sign-in for your own app](docs/rest.md#sign-in-for-your-own-app).
- **Before you upgrade:** if you use shortcuts, ask your AI to save the HTML of each (`shortcuts` with its id). Afterwards no operation reads them. They stay in the database, and are there again when you go back.
- The page for notices also shows what waits for you. The old address and icon lead to it.
- AIs are told to make designs apart from the data, so that the same look can be used with other data.
- Repaired: when an import was refused, it could name the label of a field to somebody who may not read it.

## 0.35.0

2026-12-26

- The plugin `site` is no longer part of Banto, and there are no plugins any more. With it go the pages of a workspace, `banto.js`, `/draw`, `banto draw` and `banto check`. A website is made outside, with whatever your AI finds best, and reads the workspace over the API. See [A website](docs/rest.md#a-website). A workspace that used `site` keeps its records, and its forms over the API go on working, but **its pages no longer open, and lists and forms made with `banto.js` or `/draw` stop**. Have them made anew before you upgrade. What the pages looked like stays in the blueprint, where an AI can read it.
- `get` also finds a record by a `unique` text field, such as `slug`, and by a value it had before. The answer then says `moved: true`, so a site can send an old address on to the new one.
- A preview link shows a person every change, before and after. A website or an app can ask the same link and show its own pages as they will be.
- `banto init --preset news` starts with news and inquiries, without pages.

## 0.34.0

2026-12-26

- The plugin `view` is no longer part of Banto, nor are `show_view` and `banto map`. An AI writes the page itself, and shortcuts keep it as before. A workspace that used `view` goes on: the setting does nothing, and a card made with it says on the dashboard to ask the AI for it again. The AI still sees what it showed. Pages that were only made to look at for 7 days are gone.
- A plugin that Banto no longer has does not stand in the way of other changes. The AI is told to take its setting out.

## 0.33.0

2026-12-26

- Apps you build elsewhere, such as a dashboard on a Worker of its own, can leave their sign-in to the workspace. `apps` in the blueprint says which app, who may sign in, and whether it may also work with the records. It is OpenID Connect, so existing libraries work. People show their device at each sign-in, the app never gets more than the person may, and it cannot approve. Removing the app or stopping the person shuts it at once. See [Sign-in for your own app](docs/rest.md#sign-in-for-your-own-app).
- On the page where an AI or an app signs in, a press right after the page appeared could do nothing. The button now waits until it works.
- In the plugin `view`, `slope` no longer cuts off a long name, and the letters of the ABC analysis stand in the middle of their circles.

## 0.32.0

2026-12-25

- The map of the plugin `view` has a standard for the whole world: `"plugins": { "view": { "map": true } }` uses OpenFreeMap, free and without a key. Banto draws it itself, light or dark like the page, with names in the language of the reader. `"gsi"` and a provider of your own go on as before. The pins are there also when the map behind them does not come.
- A workspace can keep a copy of the map, so that no other server learns who looks where. `banto map japan` says how large it is and what it costs, `--yes` copies it, and `banto map off` goes back. Any area works, and the world.
- Files that a plugin shows to everyone, such as pictures on the pages of `site`, now open for visitors also in a workspace where visitors have no role.
- Plugins can bring commands for the command line.

## 0.31.1

2026-12-25

- The displays of the plugin `view` were looked through one by one. On a phone the amounts and the total of an invoice are in sight, amounts are never cut off, and what goes on to the side fades at its edge.
- `attendance`, `plan` and others colored by a yes or no field drew nothing. The bars of `movers` did not begin on one line. A `tree` of many levels ran off the side of a phone. All are repaired.

## 0.31.0

2026-12-25

- The plugin `view` has a map with streets: `map` puts pins where the records are, and `route` numbers and joins them, such as the deliveries of a day. A tap opens the record, with a link to a map app.
- The map behind the pins comes from another server, so it stays off until the workspace names one: `"plugins": { "view": { "map": "gsi" } }` for Japan, or an address of your own, to which a person has to agree. That server learns which part of the map somebody looks at, and nothing else from a record. Every other page stays closed to the network.
- Records need a latitude and a longitude. Banto looks up no addresses; the AI that writes the record does.

## 0.30.0

2026-12-25

- The plugin `view` has 85 displays, up from 13: among them shares (`pie`, `treemap`), rankings and comparisons (`podium`, `pareto`, `movers`), time (`area`, `years`, `heatmap`), flows (`funnel`, `sankey`), shifts and attendance (`planner`, `attendance`, `timetable`), stock (`levels`), seats and rooms (`plan`), trees (`org`, `mindmap`), maps of Japan and the USA as tiles, and labels and tickets with QR codes. The guide lists them by what somebody wants to know.
- A page loads only the displays it uses. No library and no outside service is needed. Views that were made before go on as they are.

## 0.29.0

2026-12-25

- The plugin `view` is easier to read. On a phone, a week shows one day at a time with the seven days above it. What is pressed in a week or a Gantt chart opens in place. A state has its color in every display, a whole row or card can be pressed, and a finger turns the pages.
- `numbers` can compare, such as with last month (`than`). `calendar` shows what takes several days (`to` or `until`) and takes `color`. `gantt` shows how far the work is (`value`, `goal`) and what has to be done before (`after`).
- In a week, the line of now no longer takes the tap meant for what lies under it.

## 0.28.0

2026-12-25

- The plugin `view` has more displays: `gantt` (rooms, sites or people over time), `week` (seven days by the hour), `record` (one record in full), `matrix` (figures by two things), `progress` (how much of a goal) and `feed` (reports, newest first).
- Bars and lines can be split by a second thing, such as sales by month and shop. Every display of records can bring along what belongs to one, such as the lines and payments of an invoice: `with`.
- Months kept as text, computed days and fields of a referred record, such as `product.group`, can be used too.

## 0.27.0

2026-12-25

- A new plugin, `view`: when someone says "show me", their AI names what to show in a few lines and hands over a link. Banto draws it, as numbers, a table, cards, bars, a line, a board or a calendar. Turn it on with `"plugins": { "view": {} }`.
- The link opens once the device shows who it is. Whoever opens it sees the records as they are now, and only what they may read. It is gone after 7 days unless it is kept on the dashboard.
- `show_view` is the name of a standard tool now, so no action can be called that.
- Take the plugin out of the blueprint before going back to an earlier version, which does not know it.

## 0.26.0

2026-12-25

- The pages people see have a new standard look: approving, registering a device, connecting an AI, the dashboard. On a phone the buttons stand at the bottom, where the thumb is.
- Text follows the size the reader set on their device, on an iPhone and in a browser. `--scale` in `pages.ts` makes everything larger or smaller on top of that.
- Cards on the dashboard take the colors of the installation, and `--good` is a new color for what went well.
- If you set `css` of your own in `pages.ts`, look at your pages once: the layout and some of the markup changed.

## 0.25.1

2026-12-25

- Markdown is turned into HTML by a converter of our own, written from the specifications without any library. Japanese articles are done 3 to 4.5 times faster.
- What comes out is the same but for rare cases: a table may stand right below a line of text, and `- [ ]` with nothing behind it shows a box.

## 0.25.0

2026-12-25

- Records that are done with can move out of the database too, such as the lines of paid orders and old stock moves: `"archive": { "records": { "lines": { "after": "90d", "when": "invoice != null" } } }`. In a made-up food wholesaler the database became 72 % smaller. Totals stay as they are, and every question finds the records as before, only slower. Whoever changes one has it back. Without the setting nothing moves.
- Only collections nothing refers to can move, and `apply` says what else stands in the way. A question that needs more than 80 files of the archive is refused, with the advice to ask for a shorter time.
- Once records have moved, that workspace cannot go back to a version before this one. All others can.

## 0.24.2

2026-12-25

- A condition such as `customer == target.id and invoice == null` is looked for at the customer. Before, everything still without an invoice was gone through, of all customers, so closing one bill took longer the more was open. The same goes for a state, as in `customer == target.id and state == 'open'`.

## 0.24.1

2026-12-25

- An AI that connects for the first time no longer reads everything done in the last three days to find where its news begins. In a busy workspace that took tens of milliseconds, and many people starting at once waited for each other.

## 0.24.0

2026-12-25

- Old changes can move out of the database, so that a large workspace has room for years more: `"archive": { "journal": "365d" }` in the blueprint. Entries older than that go into compressed files where the workspace keeps its files, about eighteen times smaller. Without the setting nothing moves, and at least 90 days always stay.
- `history`, `changes`, `undo`, `restore` and `purge` reach into the archive by themselves. An old change takes about half a second longer. Only an import that has moved cannot be undone as a whole any more.
- Once something has moved, that workspace cannot go back to a version before this one. All others can.

## 0.23.4

2026-12-25

- `rename` also changes the name wherever a field stands by its name alone: `sort`, `title`, `index`, `unique`, `noOverlap`, `lock`, sums and the `set` of actions. Only expressions are still written anew.

## 0.23.3

2026-12-25

- A collection can say what its records go by: `"title": "customer"`, a text or a reference. Without it nothing has to be written, and the first text or reference names them as before.
- A record that belongs to one that belongs to another, such as the meal of a stay, goes by the name at the end of that way.

## 0.23.2

2026-12-25

- Giving a role a collection made in the same change asks nobody, as with a new field, unless something hidden comes out by it. Opening one to `public` still asks.
- `why` of a change to the blueprint names only what needs the yes, not everything else that is new.
- A record that belongs to another, such as the stay of a guest, goes by the name of that one, unless it has a text of its own that is required or stands before it. So a remark added later no longer becomes its title.
- When visitors can read a new field, the answer says so.
- `shortcuts` with `as` alone shows what that member has on their dashboard. Before, `as` was ignored.
- Undo of a change that wrote nothing says that.

## 0.23.1

2026-12-25

- A change planned for a time that nobody approved by then ends as a question at that moment: it is prepared again, a note says so, and the page no longer offers to approve it. Before, the yes was accepted and lost.
- Everybody finds in `changes` what they did themselves, also without `journal`.
- Giving a prepared change another name neither takes it off its time nor takes the question back.
- The steps of a prepared change say what an action was given.
- `apply` and `plan` take `rename` or `show` by themselves, without a `patch`.
- `changes` of one collection is fast also where that collection has very many records.
- On the command line, whatever is only true or false needs no value, such as `--compare`.

## 0.23.0

2026-12-25

Everybody goes on seeing exactly what they saw. What changes is what happens to fields added from now on.

- A new field is hidden until it is shown. `true` in a role now means the fields there are when it is written. `show`, beside `patch` and `rename`, gives a new field to roles in the same call and asks nobody: `"show": { "orders.note": ["staff"] }`. Without it, `notShown` in the answer names the roles that do not see it. The owner and the AI that runs the workspace see everything, as before.
- `"*"` in `read` `create` `update` or `fields` stands for every field, also those to come. Use it for whoever is to see everything. An engine before 0.23, should you go back, shows a role with `"fields": "*"` no fields.
- `true` leaves out a computed field that rests on something the role may not read, such as a margin that tells the cost, and says so.
- A refusal no longer quotes a condition to somebody who may not read all it goes by. They hear its `message`.
- Renamed and removed fields follow in the lists of the roles.
- The confirmation of a change to a role names the fields that come and go, with their labels, instead of showing JSON.
- `history` says `change` where it still said `tx`.

## 0.22.0

2026-12-25

- When the same member sends the same `create`, or the same action that makes a record, twice within 10 minutes, both are saved as before, and the second answer names the first under `alike`. Two equal sales are normal, so nothing is refused or asked. An AI that never got its first answer now sees that it was saved. Visitors and forms hear nothing of it.

## 0.21.0

2026-12-25

**After this version there is no going back to 0.20.0.** Data that is there moves over by itself, and what was waiting, prepared or under way goes on. A copy of Banto on a computer needs `banto upgrade` once.

- One kind of change. A change waiting for a person, prepared for later, planned for a time, an import that takes a while and one that is done are the same thing in different states, under one id from beginning to end. `changes` shows them: all, by `state`, `collection`, record or person, or one by its id, and with `wait` it answers as soon as something happens.
- New names. The old ones answer with the new one, so an AI that knew them finds its way:
  - `asks`, `prepared`, `import_status` and `journal` are now `changes`.
  - A write answers `change` where it said `tx`, and `undo` takes `change`.
  - A write that needs a person answers `state: "waiting"` with `url` and `why`, where it said `asked`.
  - `prepare` takes `steps`, and `preview_link` and `release` take `change`.
- `withdraw` takes back any of your own that is not over yet: a request, a plan (it stays prepared), a prepared change.
- A prepared change can be corrected after a person was asked about it. A page opened before that cannot approve it any more and shows it anew.
- Programs that use the REST interface, and cards of the dashboard that read `asked`, need the new names once. Permissions, confirmations and speed stay as they were.

## 0.20.0

2026-12-25

- `undo` goes by field. It puts back what a change wrote and leaves what others changed beside it. Only when someone changed the same fields since does it refuse, and it says in `details` which records, who, when, to what, and how many others could go back. `leaveChanged: true` takes those back and leaves the rest, for every change and not only for an import.
- `version` in `update` goes by field too. If others changed only other fields, the update is saved and `meanwhile` says what they did. If they changed the same ones, the refusal says who and to what. Prepared changes go by the same.
- A record that broke a rule before, because the rule came later or time passed, can be changed again as long as that makes it no worse: the note of an order over its limit, or its amount from 20 to 15 where 10 is allowed. The answer names it under `stillBroken`, and so does the page where a person decides.
- `undo` works on the newest change of the blueprint, with the questions `apply` would ask. A renamed field gets its old name back.

## 0.19.1

2026-12-25

- Repaired: when a closed record was opened and that was taken back with `undo`, it was closed again with the values of now, such as a corrected price. It now shows again what it showed before. If something in it was changed in between, `undo` says so.
- Repaired: a blueprint that takes a `lock` off closed records, or makes them show something else, asks a person first, because what they showed is lost with it.
- Repaired: `stayed` named closed records also to someone who may not read the field that stayed.
- Repaired: `purge` found the words of a record in what closed ones keep only by the formulas of now. It goes by where the value came from when the record was closed.

## 0.19.0

2026-12-25

- What is settled can be closed: `"lock": { "when": "sentOn != null", "with": ["orders.bill"], "except": ["paidOn"] }` on bills. A sent bill and its orders can then not be changed, deleted, added to or taken from, by anybody or anything, and they go on showing what they showed, also when a price is corrected later. See "Closing what is settled" in docs/blueprint.md.
- Whoever changes something that closed records show hears under `stayed` which of them keep the old value. `plan` and `apply` say under `closed` how many records a new `lock` closes.
- Going back to 0.18 or earlier is not possible after this version, because those would write into what is closed. Blueprints without `lock` work as before.

## 0.18.1

2026-12-25

- Repaired: when a record made by `"make": true` was changed so that it no longer fits, such as a bill that got another customer, the records linked to it stayed. They now go to the one that fits, which is made if there is none.
- Repaired: `ask` on `create` was passed by when an action wrote into a record that a link had just made. What the link itself fills still asks nobody.
- Repaired: `undo` could bring back a reference to a record that was deleted since. It now says so, and works after the deletion is undone.

## 0.18.0

2026-12-25

- A `ref` can find its record by itself: `"match": "room == this.room and since <= this.day", "sort": "-since"` is the price of that day, and `"match": "customer == this.customer and month == month(this.day)", "make": true` the bill of that month, made when there is none. Banto keeps it right when anything it hangs on changes, on either side, without a `when`. See "A reference that finds its record by itself" in docs/blueprint.md.
- `plan` and `apply` say under `links` how many references with a new or changed `match` find a record.
- Blueprints without `match` work as before, and going back to 0.17 works for them. 0.17 does not follow links, so take `match` out before going back.

## 0.17.0

2026-12-25

- Writing many records at once takes less than half the time: 500 records in one `create` went from 106 ms to 43 ms, 500 changes from 51 ms to 33 ms. Rules, unique fields and what refers to a deleted record are checked for all of them in one question. Which record is refused, and with which words, stays the same.
- Repaired: two fields of one collection whose names differ only in case, such as `state` and `State`, are kept apart everywhere. In 0.15.0 and 0.16.0 a blueprint with such totals or fields was refused with an error of the database, and a workspace that had them did not open. Renaming a field with several values to the same name in another case failed before that too.

## 0.16.0

2026-12-25

- Looking through many records is two to three times faster: SQLite keeps the fields of a record in columns of their own beside its JSON. With 100,000 records, a sum by month went from 146 ms to 45 ms, and a search for words in no index from 117 ms to 48 ms. Blueprints, answers, exports and backups stay as they are.
- `summarize` by a reference is as fast again as before 0.15.0: how much of one product from 67 ms to 4 ms, how much of each from 106 ms to 10 ms, with 100,000 records.
- The first opening after the upgrade writes the records into tables with columns, once: about a second for 100,000. Tables with more than 300,000 records keep the way they had. The database gets about 10% larger.
- Going back to 0.15 works, and coming here again too. The earlier version is slower with these tables, because it does not find their indexes.

## 0.15.0

2026-12-25

- Totals (`rollup`) are kept as records are written instead of counted at every look. With 50,000 records behind one total, reading it went from 9 ms to 0.1 ms, a page of 50 records with totals from 11 ms to 0.6 ms, and writing one more under a rule from 6 ms to 1 ms. Writing in bulk takes as long as before. Blueprints stay as they are. Totals that look at the clock or follow a reference are counted when read, as before.
- A `sum` takes each value to 8 decimals and adds those, so it is the same in whatever order records came and went. It differs from before only for values with more than 8 decimals. With a value of 1,000,000,000,000,000 or more among them it is empty until that one is corrected.
- The index that only served counting is gone. `summarize` by a reference had been using it where it happened to fit, and there takes as long as anywhere else again: about 0.12 s for 100,000 records.
- The first opening after the upgrade works out the totals once.

## 0.14.4

2026-12-25

- The list of what belongs to one record, such as the movements of a product, is quick also when there are tens of thousands of them and a sum is kept over them: 0.6 ms instead of 60 ms for 50,000. Such collections get one more index when the workspace is next opened. Writing many records at once takes about a fifth longer there, about 0.04 ms for each.

## 0.14.3

2026-12-25

- `summarize` with `group` and a measure over a computed field, such as `max(share)` by `paid`, could answer null, a count of 0 or an error. It came from a fault in SQLite and depended on the indexes of the collection. Nothing stored was wrong, only these answers. If you relied on such a figure, ask for it again.

## 0.14.2

2026-12-25

- Tidied inside. The largest file was split into parts that each say what they need, and what was written twice is written once. Workspaces work as before, and as fast.
- The guide tells AIs how to keep records when figures will be asked for as of an earlier day.
- When a form on a page runs an action that visitors are explicitly not allowed to run, `apply` and `plan` now say so.

## 0.14.1

2026-12-24

- With banto.js, a list inside a list now shows, and so does a form inside a list work, as they already did in pages of the workspace and through `/draw`.
- A page whose address holds a slash inside a value, such as `/news/a%2Fb`, opens.
- What a page was called while visitors could not see it no longer leads to it.

## 0.14.0

2026-12-24

For websites:

- A long list goes on: `<a data-more>More</a>` inside it. The same in pages of the workspace, with banto.js and through `/draw`, and without a script too.
- When the `slug` of a page changes, its old address leads to the new one. `/draw` tells the site's own server with `Banto-Moved`.
- Finished pages are sent to everyone for up to a minute, so a rush of visitors does not reach the workspace. A change can take that long to show. `banto draw /page` always shows the newest.

## 0.13.1

2026-12-24

- A search that finds its page of results soon, such as `contains(name, 'Item')`, no longer counts for visitors as if it had read the whole collection.
- `banto check` accepts a page made for `/draw`, and only notes that it loads no banto.js. A form without banto.js is still a mistake.
- A part of a blueprint sent as the whole is told to use `patch` (`--patch @file.json`).

## 0.13.0

2026-12-24

- The whole workspace on Cloudflare can go back to any moment of the last 30 days: `banto rewind --to "2027-01-31 09:30"`. It first shows what would go away, by whom and where. Stopped keys stay stopped, what was erased for good is erased again, nothing is sent twice, and `--back` undoes it. Only whoever holds the Cloudflare account can do it, and it works when the workspace no longer opens. From this version on it stops exactly before the change you choose. See [Take everything back](README.md#take-everything-back).

## 0.12.2

2026-12-24

- What visitors may ask for in a minute is now measured, not estimated. The page of one product counted for much more than it took, so that a busy site with 100,000 records could be turned away.
- A yes/no field written alone, such as `where: "off"`, uses its index as `off == true` does.
- A day that does not exist, such as `2027-02-29 10:00` in a text, is no time in an expression. It counted as the first of March.
- In templates: `|day` gives `12 Jan`, and `{makers.name}` gives the names of several, with commas between.

## 0.12.1

2026-12-24

- A time written by the clock of the workspace, such as `2028-04-13 12:30`, now means the same everywhere. Defaults and actions that computed from it, such as an end 90 minutes later, took it as UTC, and in Japan came out nine hours off. Records made that way before keep their wrong end; `find` with `where: "end > add(start, 90, 'minutes')"` or the like shows them.
- A list that got no answer because visitors asked for too much at once no longer says that there is nothing. The page comes with 503 and is not kept; `/draw` refuses and says why.
- One page without a key can keep a large workspace busy for about 3 seconds at most. What reads a whole large collection counts too.
- Pages for one record by a number, such as `/n/{number}`, work. `{photos.0|file}` is the first of several.
- With banto.js, times are shown by the clock of the workspace, not that of the visitor's device.
- `banto draw /news/opening` and `banto draw @page.html` show a finished page on the command line.

## 0.12.0

2026-12-24

- A page can repeat what one record holds several of: pictures, a price table, tags. `data-each="photos"` on an element, and `{item}` for each one. It works the same on the pages of the workspace, with banto.js and with the new `/draw`.
- A site with a server of its own, such as one made with Astro on a Worker, can have its HTML filled in before it answers, so that search engines read everything: `POST /draw`. The guide to the plugin site now shows the three ways to put records on a site side by side.
- `{state|label}` shows what people call an option, and `data-if="!field"` shows something only where the field is empty.
- Lists that filter and sort at once stay fast in large collections. By a reference, a member or an option this comes by itself; for other fields, name them in `index`.
- `"single": true` on a collection is for what there is one of, such as opening hours: no second record, and no id to know.
- On another site, banto.js now shows the pictures inside published text.

## 0.11.3

2026-12-24

- The guide to the plugin site says how to protect a form: a check against bots, or taking it from one place only, with a small server in between that holds a key for nothing else. Banto itself stays as it is and works with any such service.

## 0.11.2

2026-12-24

- "Lock it now", said to the AI in the folder of a workspace, closes the owner's dashboard for approving too. 0.11.0 closed only what belonged to the AI.
- A yes to a shortcut no longer takes away what its maker changed in it since they asked.

## 0.11.1

2026-12-24

- The command that brought in a site from femtocms is gone. An AI that is shown the site moves it without a program of its own, and the guide to bringing records in now says how, for any site or app.

## 0.11.0

2026-12-24

- **The passkey once, on the dashboard too.** Whoever opened the dashboard with their device decides requests in that browser with a press, for as long as an answer in the conversation would do: 8 hours after the last one, at most 24 after the device check. Whoever is signed in from before opens it once more.
- What nobody can take back asks for the device every time: erasing for good, as making keys and invitations did already. So does what has `faceId: true`.
- What a person reads when something is refused is in their language, or in the words the workspace wrote for it, on every page, in every card and on the forms of a site. Until now some of it was English, meant for programs. Programs find it as `text` beside `message`.
- The approver is read from the record as it was before the change. Until now an action that takes a record over could make the one who asks its approver, and then only the owner could decide.
- Sharing a shortcut is refused where it does not work for a role, and says why.
- A request to share one keeps the version it is about, however often the maker goes on.
- The page of such a request says when the card takes the place of one people have. The copy it was changed in is gone afterwards.
- `shortcuts` with an id and `as` shows the owner's AI what a card reads for another member.

## 0.10.3

2026-12-24

- A shortcut cannot pretend that somebody pressed something in it. That travels a way of its own now, which the page of a card never meets.

## 0.10.2

2026-12-24

- What the AI in the folder of a workspace makes as a shortcut is the owner's, and stands on their dashboard. Until now it was the AI's own, where nobody saw it. Those made before are there now too.
- Every page opened from the dashboard or the icon on the home screen has a way back to the dashboard: a request, before and after the answer, and the notices.
- The page of a request no longer promises answers in the conversation when somebody other than the one whose AI asked decides. 0.10.0 repaired that only after the device had shown who it is.

## 0.10.1

2026-12-24

- A shortcut can lead its frame to no other page, not even one of the workspace.
- It writes and sends files only after the person pressed something in that card. Until now a press anywhere on the dashboard was enough.
- Sharing a shortcut for fewer roles takes it from the others, so it is decided by someone who decides about them too, and the page says who loses it.
- A card shows only files that are in what it read. A trial sends no files.

## 0.10.0

2026-12-24

- **A dashboard with shortcuts, at `/dashboard`.** For work done over and over, an AI makes a shortcut: a card that people open with their device and use without an AI. One's own is seen by nobody else. `share_shortcut` puts one on the dashboards of a role, after someone who may decide it agreed. They can try it first.
- `shortcuts` in a role says for which roles it may share them without asking, such as `"shortcuts": ["staff"]` for a manager.
- The icon on the home screen of a phone now opens the dashboard, with requests that wait for you at the top. Notices are turned on there.
- An AI hears which requests of others its person has to decide, in `asks` and in the news of `describe`. Until now it said that nothing waits.
- When someone else decides, the answer names them and tells the AI not to wait.
- A planned change is called by the name of the record, also for those who do not see everything. Until now it was called by the text that changes.
- The page of a request promises answers in the conversation only to the one whose AI asked, not to another who decides.
- What was made and undone since an AI last looked is no longer told as new. `asks` refuses a state that does not exist. A preview does not name a collection the reader has no part in.

## 0.9.1

2026-12-24

- Undoing what an `approver` approved asks the same one. Until now anyone with the right to approve could agree to it.
- A name in `approver` or `tell` is the role if there is one of that name, else the member. What an expression gives is always a member. Until now one name could reach both.
- An `approver` that can never be a person, such as `=target.team` instead of `=target.team.head`, is refused with the field to use, and so is one without `ask`. A `tell` like that, and an approver nobody has registered yet, are pointed out.
- An imported CSV that waits for a person says who the `approver` is.

## 0.9.0

2026-12-24

- The owner and banto can try a write as someone else: `create`, `update`, `delete`, `restore` and every action take `as` with the id of a member, or `public`. It only tries, never saves, and says what they would hear.
- A step of an action can repeat over the records that match: `"each": { "from": "members", "where": "active" }`. A month's bills for everyone are one action.
- `approver` beside `ask` names who alone may approve a request, such as the head of whoever asks. The owner always can. Nobody approves their own.

## 0.8.23

2026-12-24

- `undo` and its preview list the notices that already went out with the change, in `alreadyTold`, so that nobody acts on what no longer holds.
- `messages` always has the link to turn notices on. Until now it was missing where no action sends one, though requests that wait for a person ring the phone too.

## 0.8.22

2026-12-24

- The preview of undoing an import now tries it, so it says how many records come back, how many stay and why. A person who is asked sees the same numbers. Until now it only counted the records nobody had changed.

## 0.8.21

2026-12-24

- `find` in a step of an action, and the list of a notice, order records that are alike in the way the operation `find` does. With `-createdAt`, the last of several made together comes first.
- `history` says plainly when someone may read a record but not its history.

## 0.8.20

2026-12-24

- **People can write a record whose default points to something they may not see.** With running numbers as the guide teaches them, members without a right to read the series could not create anything. What a person sends is still checked with their own rights; what the workspace fills in is not.
- `banto wait` for an approved import ends when all rows are in, and the workspace no longer closes while an import is still running.
- Making the condition of a role stricter does not ask, also when a part of an `or` is taken out or a condition is added. The same comparison judges `ask`.

## 0.8.19

2026-12-24

- A condition that compares a hidden field with one the person fills through an action asks a person too, as 0.8.18 does for fields they write directly.

## 0.8.18

2026-12-24

- A hidden field is compared with something of the person's own also where they wrote it into a field before, through a formula or a reference. Such a condition asks a person now, like one with `input`.
- `free_time` shows the times of the bookings, so other dates behind it ask too, also for roles that ask because they read every booking.

## 0.8.17

2026-12-24

- **Changing where a line is does not ask.** Points, prices and states that visitors see are often computed with a condition on a field they may not read. 0.8.16 asked at every change of such a formula. Now it asks when a field comes in new, or when its value itself comes out instead of a condition on it.
- **A refusal and a free time are answers too.** Where someone chooses what a hidden field is compared with, in an action or in a rule, a few tries give its value. `free_time` could show numbers and conditions of the bookings behind it. Such a change of the blueprint asks a person now.

## 0.8.16

2026-12-24

Security, a second part to 0.8.15.

- **A condition of a sum shows as much as the value.** Counting the people with a salary above some amount, often enough, gives the salary. So a condition on a field someone may not read asks a person, like the field itself.
- **Agreeing to one way of showing a hidden field is not agreeing to every way.** Where "high" or "low" was approved, the exact number asks again.
- Simple questions of visitors that go through every record count in what all visitors may ask for in a minute.

## 0.8.15

2026-12-23

Security. Bring this version in if visitors, members or other services use your workspace.

- **A changed formula cannot show anyone what they may not read.** A formula, a sum or a notice is computed with the rights of the blueprint, so an AI that changed one could make a hidden field visible to members, or send it out with a hook, without a person hearing of it. Only visitors who read the field directly were looked after. Now `apply` follows every field to everyone it reaches, and asks. The usual value of a field that decides who may read a record asks too.
- **One question cannot keep the workspace busy.** A visitor could write a condition that took more than half a minute with 60,000 records, while everyone else waited. What a question takes is estimated before it begins.
- **A copy of a notice from another service does not run twice** when it comes under another id. GitHub and another Banto do not sign the id.
- Changing the time zone asks whenever a confirmation goes by the clock, also through `time()` and `weekday()`.
- Notices to phones go only to the exact addresses of the four push services.

## 0.8.14

2026-12-23

- **Blueprints that 0.8.13 found too deep or too long are accepted again.** It measured before it had shared everything: a discount for the second child, a list of parts with parts of their own, or office hours in a place where the clocks change were refused. Now nothing is written twice within one query, and sums that look at each other through references no longer pile up.
- Reading records with many computed fields is faster: everything they share is computed once per record, and only for the records that come out. `summarize` does the same for several measures of one field.

## 0.8.13

2026-12-23

Bring this version in if your workspace runs on Cloudflare and computes fields from other computed fields.

- **Calculations that build on each other work on Cloudflare too.** A subtotal, a discount, the tax on it and a total were enough to make every read of the record fail there, though `apply` had accepted them. Now each is computed once, however often it is named, so such sums also come up to four times faster. What would still be too deep or too long is refused by `apply`, on your computer as well.
- **A workspace with an older blueprint can be moved.** `load` judged every old version by the rules of today and refused the lot.
- `import_csv` says which entries of `when` did not run for the rows it brought in.
- An action that writes a booking and then writes it back is no longer refused as full.

## 0.8.12

2026-12-23

- **Many messages go out without pauses.** `banto serve` sent 20 every 5 seconds, so a long import with hooks kept notices to phones waiting for minutes.
- **`messages` tells more.** Which record a hook was about, by name, and for each inbox the last notice it turned away and why, so that a wrong secret can be told from silence.
- A job with `"missed": "each"` leaves a note when it catches up late, as the others do.
- `verify` with `token` refuses settings that do nothing there, such as `prefix`.

## 0.8.11

2026-12-23

- **A record is called the same everywhere.** One without a text of its own goes by what it refers to, such as the customer of a booking. Previews did that, but the journal and what an AI hears at the start had no name for it.
- **Bookings that are there stay changeable when `max` goes down later.** A new note, or a shorter stay, was refused because the rooms were too few by then. Only what takes more time or more rooms is looked at.
- Importing files is offered only to roles that may send them, and a refusal to upload says which right is missing.
- The guide says that `createdBy` and `createdAt` have to be listed in `fields` like any other field.

## 0.8.10

2026-12-23

Bring this version in soon if you use `ask` on collections and import CSV files.

- **Taking back a CSV import asks a person where deleting or changing its records would.** It did not. A change can no longer be saved anywhere while a confirmation is open.
- **A visitor hears the message you wrote, and not the condition behind it.** A refusal, or an answer that waits for a person, showed the condition with the names of its fields.
- **A form on a page no longer says that it is done while a person still has to agree.** It shows `data-asked`, or a sentence that it was received and will be confirmed.
- **What ends as it was is no change.** Writing the value a record already has asks nobody, sets nothing off, and leaves the version as it is.
- `preview` also shows computed fields of records that read the changed one through a reference.
- `invite owner` on a computer without a registered device gives the link at once, instead of an approval that needs the same device.
- Switches of the command line take `true` and `false`, as in `--hooks true`.
- The guide says that two empty fields are equal under `==`, and that a reference after `before.` leads to the record as it is now.

## 0.8.9

2026-12-23

- **A time in a condition is read rightly wherever it stands**, also inside `if()`, `coalesce()` and `add()`, and beside a value that is a day for one record and a moment for another. `coalesce(at, '2027-04-09 09:30') == '2027-04-09 09:30'` found nothing.
- **`misfits` counts values that a new type keeps in another form**, such as days in a field that became a `datetime`, or `"12"` in one that became a `number`. Conditions and sums miss them until they are written again, and nothing said so.
- **What a computed field reads no longer counts against whoever asks for it.** Some could be read but not used in `where`, `sort` or `summarize`.
- `if(n > 3, n > 4, false)` in a formula gives true or false, not 1 or 0, and so does a formula that names a boolean.
- A step that looks up a record takes `sort`, and conditions take `not in`. AIs kept writing both.
- `create` with `unless`, and the list in `tell`, go by the `sort` of the collection when several match.
- Messages say what is the case: a long chain of computed fields is no longer called a circle, new records that set each other off name the limit of 10, `as: "public"` says that visitors may not, and a preview of many records says for how many it shows computed fields.

## 0.8.8

2026-12-23

- **A time written in a condition is read like one written to a field.** `at <= '2027-06-03 20:00'` compared letters with the stored time in UTC, so in Tokyo it was 9 hours off, and `==` found nothing. A day beside a moment is its beginning where the workspace is, also in `startsAt >= today()`. If a condition of yours moved a day by some hours to make up for this, take that out. Text that is no time is refused.
- `missed` with a length says also what it left out when the latest time still ran.
- A column of a CSV file that holds names where ids are expected says how to map it.

## 0.8.7

2026-12-23

Two of these are about who sees what. If a role may read only some fields of a collection, bring this version in soon.

- **Prepared changes keep to what a role may read.** `prepare` answered with titles taken from fields the role cannot read, and `prepared` showed old values and the changes of colleagues in such fields. What a reader sees of a change is now decided in one place, and a test calls every operation with every argument to look for more.
- **The condition in `ask` of a role is judged when the change is complete**, with what `when` did to it. Before, `when` could take a record past the limit without anyone being asked. Notices, too, now tell the values at the end.
- **A change is one per record, however many steps wrote it.** `preview`, the journal, `history`, `undo` and hooks show from what it was to what it is, and the version goes up by one. A hook used to get one message for each step.
- **An import with `hooks: true` can be undone together with all it set off.** It was refused, because its own `when` looked like a later change.
- **`when` hears what another `when` did to a record that was just made**, as an update. It was silent.
- **Decimals come out as on paper**: `0.1 + 0.2` is `0.3`, in formulas, sums, conditions and `summarize`. A rule such as `paid >= total` could refuse a bill paid to the cent.
- **`purge` clears the changes read from a CSV file too**, and `stillInFiles` names imported files that still hold the record.
- **Records written together stay in their order**, such as the lines of an order or the rows of a file. They came back mixed.
- **A moved workspace finds words.** After `load`, or a `deploy` of a local workspace, `search` found nothing in collections with an index.
- `misfits` in `plan` counts records that break a new rule, `unique` or `noOverlap`, whose next change will be refused.
- `plan` says when a role that names no fields will see a new one.
- A blueprint whose `noOverlap` has the same field in `from` and `to` is refused, with what to write instead. It refused every record.
- `when` on a delete can use `id`. `search` in a collection without text finds nothing instead of failing. Limits of 0, empty `measures` and the like are answered with what is wrong.
- A new order of the inputs of an action, or of actions and jobs, is saved.
- On your own computer, what was answered is on the disk also when the power goes out right after.

## 0.8.6

2026-12-23

- **The answer of a write shows the record as it ends up**, with what `when` did to it. It used to show the price from before.
- **`find` in a step takes the first record in the order of the collection's `sort`.** It always took the oldest, whatever `sort` said, so a price list could give an old price. If an action has a `find` where several records can match, look at the `sort` of that collection.
- **Defaults are worked out in the order they need each other.** One that stood above the field it uses was computed as if that field were empty.
- **`free_time` with dates includes the day given as `to`**, as its description said.
- A number or a yes from a list or radio buttons on a page is accepted. It was refused as text.
- A new order of fields is saved. It used to be dropped without a word.
- The note about records that are empty in a new field counts only those that are, and says when only an action can fill them.
- `catch_up` marks a new record as new also when an action went on with it.

## 0.8.5

2026-12-23

- **What became due while Banto was not running is done in the order it was due**, planned releases, jobs and the inbox together. Until now, a bill of 9:00 could go out with the old price although a new one was planned for midnight. Where a computer was off over a planned change, look at what the jobs did afterwards.
- **A formula that newly shows visitors a field they may not read asks a person**, as adding the field to the `public` role does. Counts and sums do not ask.
- The preview of `restore` names what stays as it is.
- The help of `check` says that it is for pages of other websites. `plan` and `apply` check the workspace.

## 0.8.4

2026-12-23

- **A request that waits for you rings your phone**, if you turned notices on at `/notify`, when a job, a visitor or somebody else made it. Those from your own conversation do not. Several come as one, at most every 10 minutes.
- A notice whose record was purged before it went out no longer turns notices off on that phone. If a phone went quiet after a purge, turn them on again at `/notify`.

## 0.8.3

2026-12-23

- **Messages of hooks no longer keep the words of a purged record.** One without the id in its text stayed for up to 90 days, or was still sent if it was waiting. Now a message is emptied once it has arrived, and a purge removes those about the record that wait or failed. The next purge also empties what earlier versions sent.
- **A step left out by its `if` no longer breaks the ones after it.** What it would have named with `as` is empty.
- **`-` and the like between dates are refused when the blueprint changes**, with the right way to write it. Until now they gave a wrong number. A blueprint that has one keeps working, but has to be corrected with its next change.
- **After 30 notices in an hour, the rest come as one**, with their titles. They used to stay silent.
- **`preview` shows whom an action would tell what**, in `notices`.
- A job that did not run because it was later than `missed` allows leaves a note.
- **One approval for things that belong together**: `purge` takes `records`, `invite` takes `people`.
- A form on a website empties the last answer when it is sent again.

## 0.8.2

2026-12-23

- **Security: the journal keeps to what a member may read.** A role with `journal` could see that records outside its reach had changed, and the reasons given for changes to hidden fields and settings.
- **Purging a record also erases the requests it came from**, such as the approval of the file it was imported with. A record purged earlier stays in an old request; purge has nothing to go by any more, so check `asks` if that matters to you.
- **The first device a person registers ends their other unused links.** Until now each stayed good for 3 days. A link that led to a request still leads there.
- **A long CSV file is no longer refused for what comes earlier in it**, such as shipping stock that arrived further up. A trial lists rows it cannot judge in `unsure`.
- **Adding days or months goes by the clock on the wall.** 9:00 stays 9:00 across a change of the clocks, and a month from the 31st is right in every time zone.
- `find` and `get` take `fields`, to read only some of them.
- The owner and banto can look `as` another member, or as a visitor, to check what a role shows.

## 0.8.1

2026-12-23

- **Dates are right all year where the clocks change.** `date`, `time`, `month`, `weekday`, `add` and `days` used today's offset for every date, so opening hours in July were an hour off when asked in January. Places without summer time, such as Japan, were never affected.
- A job at midnight on a day whose midnight is skipped runs that day, not at 23:00 the day before.
- **A booking that lies in a closure added later can be changed again**, made shorter, marked as done, or brought back with undo. Moving it to another closed time is still refused.

## 0.8.0

2026-12-23

- **Banto can tell you on your phone.** Ask your AI "let me know when …", open `/notify` of your workspace on the phone once, and turn notices on. On an iPhone the page goes on the home screen first; it shows how. Only what you asked for comes, the same thing not twice, and private words can stay off the lock screen.
- **Security: `history` keeps to what a member may read.** A role with `journal`, or with a right to change records that it cannot all read, could see the earlier versions of hidden fields and records. Upgrade if you have such a role.
- In a blueprint this is a step of an action, `tell`. It can hold a list, such as tomorrow's visits. When no phone could be reached, your AI finds a note.
- Expressions know `time(x)`, the time of day in the workspace, such as 09:30.

## 0.7.2

2026-12-23

- **After a stop, what is due runs before the first answer.** For some seconds, sums could still be the old ones, without a word. Where it takes longer, the answer says so in `overdue`.
- **`add(date, 9, 'hours')` gives the moment 9:00 of that day** in the time zone of the workspace. The hours were dropped before. Opening hours can now be written as a rule; the guide shows how.
- **`days` between a day and a moment counts from midnight in the workspace**, not from midnight UTC. In Japan it was 9 hours off.
- **`noOverlap` refuses an end without a start.** A record with neither takes no time, and the plan says so when `from` is not required.
- **Steps go through lists that are already there**: `"each": "target.lines"` for the lines of the record, `"input.product.parts"` for those of what it refers to.
- Jobs know `"last weekday"`, and expressions know `replace(text, part, new)`.
- Where no device is registered yet, `asked.url` itself is the link that registers one and goes on to the request.

## 0.7.1

2026-12-23

- **A collection with many computed fields can be read again.** Since 0.5.3, rounding, adding months and joining text counted as references, and such a collection could be refused as "too many references or sums". The limit now only holds for what a caller writes.
- **A daily or monthly job that did not work is tried again** instead of waiting for its next time, and a note says so. What already went through is not done twice. `retry` with its name runs it at once.

## 0.7.0

2026-12-23

- **Jobs at a time of day.** `"at": "09:00"` with weekdays, a day of the month, the last day, the second Tuesday or once a year, in the time zone of the workspace. Before, only intervals.
- **Times that passed while Banto was not running are no longer skipped in silence.** The job runs once and a note says how many times it should have. `"missed": "each"` makes up for every one, for monthly fees and the like.
- **`when`: an action follows a change of a record**, such as an order when stock falls below 5. Both are one change, and one undo takes both back.
- **`inbox`: other services can send notices**, such as a payment from Stripe or a message from LINE. Only what they signed is let in, the same notice runs once, and what cannot be dealt with is kept and tried again. Opening one asks a person.
- **An action that asks for a confirmation now also asks when a job runs it.** Before, a job went past it. If a job of yours should pass, write `actor.role != 'system' and ...` into the condition.
- A job that works on more than 200 records goes through all of them, also when some are refused.
- `messages` shows when jobs run next and what went wrong with them. `retry` tries again what failed.
- Importing a CSV file says which columns were left out because only actions write those fields, and how to bring them in.

## 0.6.0

2026-12-23

- **Closed days.** A booking rule can name the collection of holidays and days off, for everyone or for one person. Bookings then are refused, and `free_time` no longer calls these times free.
- **An action can look something up and answer.** A visitor types the number of a repair and hears its state, without a right to read anything. A new answer for a role is a wider right, so a person is asked.
- **Trying a change shows what it does to totals**: the new balance, the seats left. Before, only the fields that were written showed.
- Older records can be imported together with their states and other locked fields. A person is asked once.
- A problem that many rows of a file share is listed once, not once for every row.

## 0.5.3

2026-12-23

- A record whose length is summed up from others, such as a visit with several services, can no longer grow into the next booking.
- Forms on a page: boxes that share a name, and lists that take several, now send all that was chosen. Before, only the last arrived and the form was refused.
- `round()` takes a half up as on paper: 7.755 becomes 7.76. `floor()` no longer loses one to the way computers store numbers. **If you round tax, look at whether your totals are the ones you expect.**
- Two months after December 31 is the last day of February, not March 3.
- Joining a whole number to text gives `6`, not `6.0`.
- A time put together from a date and an empty hour is refused instead of becoming midnight.
- For AIs: help for the actions of a workspace (`banto book --help`), the time in the workspace in `describe`, a clear answer when a role cannot use an operation, and looking into a CSV file before the first collection exists.

## 0.5.2

2026-12-23

- Counting the records with one tag takes about 2 milliseconds even when 50,000 have it, instead of 80. This holds for those who may read all records of the collection.
- Writing records with several values is faster. What keeping them ready costs went down by about a third.

## 0.5.1

2026-12-23

- **Fields with several values are fast now**, such as the tags of an article. With 100,000 records, finding those with a rare tag, counting them, and checking that nothing uses a tag before it is deleted each take about a millisecond or less. They took up to a tenth of a second.
- A `rollup` can count through such a field: how many articles each tag has.

## 0.5.0

2026-12-23

- **Bookings of what there are several of.** `noOverlap` takes `max`: 5 rooms of a kind, 12 bicycles, 3 hairdressers. It counts at the busiest moment, and a booking can take more than one.
- **When is something free?** `free_time` answers from the same rule that refuses a booking: for one room or for all, for a length of time, within opening hours. Visitors can be allowed to ask it without seeing any booking.
- A step in an action can repeat for each day between two dates, such as the nights of a stay, and `weekday()` tells weekends from other days.
- A step can use the record that is there and create one only when there is none, such as the customer with this e-mail address.
- Undo works again for a change whose later changes were all undone.
- Answers now say when a new field stays empty on existing records, when a member sees nothing because no record names them yet, and which booking is in the way, at local time.
- Importing a file into a collection that numbers its records works for files of any length.
- The guides for AIs say more about limits people mention, documents that were sent out, numbers that go up, and tax.

## 0.4.7

2026-12-23

- An approved CSV import is compared with the trial in every value, and with the blueprint. If anything changed in between, nothing is written.
- Where a confirmation applies, any new name for a field or a choice asks a person, because that is what a person reads before saying yes.

## 0.4.6

2026-12-23

- **The Banto on your computer follows your workspace.** When a command or an AI speaks to a workspace with a newer version, the copy here moves up to the same one by itself. The files come only from where the copy came from. A copy with changes of its own stays as it is, and a workspace never changes its version unasked.

## 0.4.5

2026-12-23

- **Please bring your workspace up to this version too.** It closes what a second round of the review found. We know of nobody who used it.
- An approved CSV import writes exactly what was tried before. If the blueprint or the data has changed since, it writes nothing.
- Exchanging the names of fields or choices where a confirmation applies asks a person, because that is what a person reads on the page.
- The page that erases a record for good shows only its title until the person has shown who they are.
- Stopping a lost device also ends the time in which confirmations could be answered in the conversation, and names the AI connections made since the device was registered.
- With a registered device, what asks for the device (`faceId`) can no longer be approved with the owner's key.
- The right to read the journal shows only collections, records and fields the member may read anyway.
- `summarize` takes up to 20 measures and 5 groups, and one question follows a limited number of references and sums.

## 0.4.4

2026-12-23

- **Please bring your workspace up to this version.** It closes gaps found in a review of our own: what a visitor could read or slow down, how a confirmation could be gone around, and what stood in error messages. We know of nobody who used them.
- Only the owner approves changes to people, keys and the way the workspace works, whatever else a role may approve.
- A release planned for a time does exactly what was approved. If the data has changed by then, nothing happens and a note says so.
- Changing what a confirmation is computed from asks a person, as changing the confirmation itself does.
- The address of a message from an environment variable cannot be one whose name begins with `BANTO_`.

## 0.4.3

2026-12-23

- `purge` leaves nothing in the database file on your own computer. Before, the text could still be found in the file. The first `purge` after this version also cleans what earlier ones left behind.
- The page that asks before erasing for good shows whose record it is and what is in it, not only an id.
- `withdraw` takes back a request that still waits for a person. Tell your AI "never mind", and nobody can approve it later.
- A confirmation about a record without a name of its own, such as a quote, says which customer it is for.
- The command line: `banto files` works, `banto wait` ends when there is no such request, and `--records @file.json` reads the file. Mistakes with `approve`, `decline` and `export` say what to do.

## 0.4.2

2026-12-23

- Banto talks less. An AI connected to it does what was asked and stops, and brings something up unasked only when staying silent would do real harm.
- It no longer mentions new versions by itself, and no longer looks for them once a day. Ask your AI, or run `banto upgrade --look`.
- The page after registering a device keeps the second device behind one line.

## 0.4.1

2026-12-23

- Turning Markdown into HTML takes about a third less time on Cloudflare for long Japanese texts.
- An e-mail address or URL in `<…>` inside a link is now plain text there. It used to become a second link, which broke the outer one.

## 0.4.0

2026-12-23

- CSV files go in and out. `read_csv` looks into a file, `import_csv` tries every row and then writes, `import_status` says how far it is, and `export_csv` makes a file for Excel. On the command line: `banto import-csv customers.csv customers --preview`.
- It reads UTF-8, Shift_JIS and UTF-16, numbers such as `1,200円` and dates such as `令和8年12月23日`, and lists what does not fit by line.
- One `undo` takes an import back, however large it is.

## 0.3.0

2026-12-23

- Markdown is turned into HTML by the converter of femtocms, written in Rust. It follows the CommonMark rules, keeps the alignment of tables, handles bold next to Japanese brackets, and is faster on long texts.
- A bare URL ends where Japanese text goes on, instead of swallowing it.

## 0.2.2

2026-12-23

- Check lists in Markdown (`- [ ]` and `- [x]`) show as boxes.
- What Markdown can do is written down in [Writing a blueprint](docs/blueprint.md).

## 0.2.1

2026-12-23

- `banto upgrade` finds new versions in any copy made with `git clone`. In a copy of 0.2.0, run `git pull` once instead.

## 0.2.0

2026-12-23

- **Upgrading is one command.** `banto upgrade` tries the new version on a copy first, then changes over. A workspace on Cloudflare is deployed again and checked, and goes back by itself if the new version does not answer. Data, keys and devices stay.
- An AI that works from the command line mentions a new version when there is one. It never upgrades unless you say so.
- In the folder of a workspace that you put online, commands now use the one online. Before, they went on using the copy that stayed on the computer. `--here` still reaches that one.
- An installation is now called a workspace. Existing folders, logins and data stay as they are.

## 0.1.0

2026-12-23

The first version: one blueprint, confirmations, undo, files of any size, several AIs at once, the website plugin, `banto deploy`, `banto login`, and moving in from femtocms.
