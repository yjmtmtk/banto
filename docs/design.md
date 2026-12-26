# Why it is built this way

[日本語](ja/design.md)

Obanto is the next generation of [femtocms](https://github.com/yjmtmtk/femtocms). It keeps the idea femtocms showed, a small backend that an AI uses as its tools, and leaves the frame of a CMS behind.

## What changed

In femtocms every record has a draft and a published state, and the kinds of roles are fixed. That fits news well, but not bookings or stock. In Obanto, publishing, roles and business actions are all ordinary rules in the blueprint.

| | femtocms | Obanto |
|---|---|---|
| Publishing | A special state every record has | A condition in `where`. Collections that do not need it do not have it |
| Roles | Chosen from fixed kinds | Written per collection, record, field and action |
| Business actions | Reading and writing records, plus ledgers for seats and stock | Named actions in the blueprint. Seats and stock are protected by rules, not by a special feature |
| A person's check | Can be asked for before publishing | Set with conditions, such as an amount. Without any, almost nothing stops |
| Screens for people | None | None. People answer in the conversation. Only once at the start does a small page check that it is them |
| Runs on | Cloudflare | Node.js and Cloudflare |

## What gets built

- **What loses its meaning as AIs get smarter and faster is left out.** Ready-made screens, shortcuts for things an AI will soon do by itself, help with what it now gets wrong: they cost something forever and are worth less every year.
- **What gets better as AIs get better is built.** Records that hold, rules nobody gets around, confirmations, a journal, undo, and a clear answer when something is refused. The more an AI can do, the more these let it do.

So the question for each addition is what a much better AI would make of it. An example: the plugin `view` drew ready-made tables, charts and maps, so that an AI had to write only a few lines. It was good at that, and it was taken out, because writing the page itself gets quicker and better with every AI. The frame that keeps such pages and holds them to the rights of whoever opens them stayed.

## Six decisions

### 1. The blueprint is data that can change while running

When collections and actions are code, every change takes a developer and a deployment. In Obanto they are JSON, so an AI can try a change (`plan`), make it (`apply`) and go back to an earlier revision. No change deletes existing data.

So ordinary changes are left to the AI. A person is asked only about what roles may do, messages to the outside, and changes that would get around a confirmation someone set.

### 2. Expressions only become SQL

Permissions, searches, rules and computed fields are all written in one small language, and the only way to run it is SQL in SQLite. With a second evaluator in JavaScript, sooner or later the two disagree, and a record hidden in a list shows up on its own. With only one, they cannot.

Values never go into the SQL text. A condition that cannot be computed counts as not true, which means refusing or asking a person.

A computed field may build on others. Written out in place, each would be computed again wherever it is named, and Cloudflare refuses expressions nested over 100 deep. So what is needed more than once, or would get too deep, is computed once in a row below and used by its name. Obanto measures the depth itself, the same on Node and on Cloudflare: a blueprint accepted on one runs on the other.

### 3. Rules look at the state at the end of a transaction

Seats left is a sum over bookings, and the rule says `left >= 0` on the session. Writing a booking also checks the session that sums it up, so capacity holds however the booking came in. The states in between do not matter, so an action that breaks a rule for a moment, like moving someone to another session, can still be written.

For the same reason a change is one per record: from what it was before all of it to what it is after. Steps, `when`, imports and jobs may write a record several times on the way. Preview, journal, undo, hooks and requests are all told from that one list, so they cannot disagree. What must wait for the end, such as a notice to a phone, waits in one place.

### 4. A request is something that ran and was rolled back

An operation that needs a person really runs inside a transaction. We record what changed, then roll it back. The person sees what happens, not a guess.

On approval it runs again as the one who asked, and the outcome is compared with the record. If it differs, it does not happen. Only new ids and times based on now may differ. What the person approved is what they saw. Whoever asked sees less until then: not what is worked out from fields they may not read, since a try would otherwise show what the question is there to guard. Compiling says what an expression reads, so nobody has to mark such fields.

A change is one thing from beginning to end. Prepared, waiting for a person, planned for a time, running for a while or done, it goes by the same id, `tx_…`, and that is its id in the journal. Requests, prepared changes and imports are not three mechanisms but states of one (src/changes.ts). So `changes` answers for all of them, and `withdraw` and `undo` work on any. A change that ends with its call is only written to the journal and leaves nothing else. A prepared one can be corrected after somebody was asked, and asked about again. Every answer says which of these questions it is for, so a page opened earlier cannot approve what nobody saw there.

### 5. An AI is always treated as an AI

Whoever connects over MCP is banto, even with permission from the owner. banto, and members registered as AIs, cannot approve requests. They can ask for keys and invitations, but a person always approves, and the key or link appears only on that person's page.

### 6. Ask only when someone decided so, or when it is needed

If everything asks, people approve without reading, and it protects nothing. So what can be undone does not ask. It goes into the journal, and `undo` reverses it.

Only these ask from the start. Without them the other protections mean nothing.

| Asks | Why |
|---|---|
| Deleting without a trace (`purge`) | Cannot be undone |
| A rule by which records are erased by themselves (`erase`), or one that reaches further | The same, and nobody is asked again |
| Giving a role more, opening `public` | An AI could give itself or others more power |
| A formula, sum, answer or notice that shows someone what they may not read | It gives the right to read by another way |
| Loosening the write limit of AIs | An AI could remove its own stop |
| Adding or changing people, invitations, making and stopping keys | Changes who can enter the workspace |
| Changing what a confirmation or a condition of a role is computed from | The confirmation would stay, and never come |
| Adding a role back that members still have | They would have its rights at once |
| Adding or changing messages to the outside | Data leaves and cannot be taken back |
| Opening an inbox for another service, or changing one | Someone outside can then set off an action |
| Stopping or changing what takes down exports and opened files | An AI could take something out unseen |
| Taking away who reads what, or letting more be read | An AI could carry everything off unseen |
| Removing a confirmation, or adding an action that gets around it | The confirmation would mean nothing |
| Undoing what a person approved | An AI would overturn a person's decision |

People decide the rest by talking. A condition in `ask` of an action stops whoever calls it, only when it is true. To confirm creating, changing or deleting records as such, put `ask` on the collection. It looks at each record that ends up changed, so adding another action does not get around it. `ask` on a role applies to that role alone. That is easy to get wrong, so `describe`, and every change to the blueprint, points out when banto is not covered.

Changes that only make things stricter do not ask. If we cannot be sure a change is stricter, it counts as looser.

An AI that gave someone a link can wait for the answer with `wait` on `changes`, up to 45 seconds at a time. The workspace does the waiting, by looking at one row once a second. The person does not have to type that they approved, and the AI does not keep asking.

The same goes for talking. An AI connected to Obanto does what was asked and stops. It brings something up unasked only when staying silent would do real harm: lost data, wrong money, a broken promise, or private things seen by others. New versions, tidying up and better ways to work wait until someone asks.

### A new field is hidden until somebody shows it

A workspace grows by fields, and the AI that adds one thinks of the person asking, not of everybody else who reads the collection. If `true` in a role meant "whatever is there", the cost price added in spring would be on the website in summer, and nobody would have decided it. So `true` stands for the fields there are when it is written, and is stored as that list. `show` gives a new field to roles in the same call, and the answer names the roles that do not see it, so it is not forgotten either. Whoever is to see everything gets `"*"`.

- Fields may still tell each other. A margin tells the cost, so `true` leaves out what is computed from something hidden, and a refusal does not quote a condition that goes by it.
- We did not put secrecy on the field itself ("only for managers"). Then two places would decide who sees what, and they could disagree. The role decides.
- Blueprints written before 0.23 are read as if their list had been written out then. Nobody sees less or more than before, and only fields added from now on wait to be shown.

### Several roles add up by record, and never within one step

Somebody in sales may also sit on the safety committee. Without several roles, each combination of people's duties would need a role of its own. A group is no separate notion: it is a role, perhaps one that allows nothing and only says who belongs.

What is dangerous is the adding up. If the rows of one role were joined with the fields of another, somebody who sees all of their own orders and the amounts of the others would see the cost of the others too, though no role shows it. So a field is seen in exactly those records in which some one role shows it. Elsewhere it is empty for them, also in what they filter, sort, search and sum up, since a list in the order of a hidden price tells the price. A change, an approval and an undo each take one role that allows all of it. A test makes up workspaces and compares what somebody with several roles gets with what their roles show one by one.

### A role that ends is worked out, not taken away

Somebody who helps out until March keeps the role in April if a person has to remember to take it away, and also if a job has to do it and does not run. So the end belongs to the role of a member, and whoever asks who somebody is compares it with the clock (`src/terms.ts`). Nothing has to happen at that moment for the right to be gone. The journal and `when` hear of it soon after, but nothing depends on that.

An end belongs to one role and not to the person, because somebody from sales who helps in support until March stays in sales. Without a role that holds, a person is out like somebody who was stopped. An earlier version of Obanto, which knows no ends, finds only the roles without one, so going back gives nobody more.

### Keys carry no permissions

If every key had its own permissions and limits, reading the blueprint would no longer tell you who can do what. A key in Obanto has a holder, an expiry and an off switch. What it may do, and how often, belongs to the role. For an AI with other permissions, add a role and a member.

An AI whose role has no limit still stops at 1000 writes an hour. Ordinary work never gets there, and one stuck in a loop stops.

### Reading leaves a trace, where somebody wants one

A person who copies the customers page by page is slow, and somebody notices. An AI does it in a second, by mistake or because a text it read told it to. Nothing is changed, so neither the journal nor undo helps. What helps is that it is known, and that it ends early. So a collection can have `reads` (src/reads.ts).

- **Counted is what was shown, not what was asked.** Whatever hands out what is in a record says which one, and the end of the operation looks at all of them. A list of guarded operations would miss the next one, a formula that shows a phone number, or a refusal that quotes a record. A test puts a word of its own into every record, runs every operation, and looks whether each word that comes out has its record written down.
- **Different records in a day, not calls.** One call can bring 500 records, and good work reads the same ten all day. Each is written down once a day, so reading again writes nothing, and whoever has reached the limit can finish what they are at.
- **All or nothing.** Half a list looks like a whole one, and an AI would answer from it. So the refusal shows nothing, and says how many are left and that totals do not count.
- **A write is not refused for what it would show.** It is right and wanted. Only its answer comes without the record.
- **Free where it is not wanted.** A workspace without `reads` does nothing for it. With it, reading 50 new records among 100,000 takes 1.3 instead of 0.5 ms, and reading them again takes no longer than before. A line for each member, record and day takes about 70 bytes.
- **We did not guess what is unusual.** The number is written by whoever knows the work. What happens then, a notice, a record or a call to another service, is an action like any other.

### What nobody needs any more goes by itself

Everything here is made to keep: the journal, undo, versions, the archive. Personal data must not be kept for ever, and an AI that remembers to look every month is a promise, not a rule. So a collection can say when its records go (`erase`, src/expiry.ts), and one part takes them out of everything, whoever asked for it (`erase()` in src/eraser.ts).

- **A person agrees to the rule, not to each time.** Someone asked every day soon says yes without reading. So the question comes once, with what matters then: how many records it concerns today, a few of them by name, and from which day on. It comes again when the rule reaches further.
- **Time instead of a question.** What cannot be undone needs a moment in which it still can. A record goes when the condition has held for a while as Obanto saw it, not when it was true on paper. A wrong date, or a rule that hits everything, shows in `erasures` for days before anything is lost.
- **Only the words go, where the figures are needed.** Bills have to stay for years after the customer may be forgotten. Emptying some fields leaves the record, its sums, and what refers to it, and takes the words out of its past too.
- **Nothing is left pointing at nothing.** A record in use stays, and that is told. What refers to it can have a rule of its own, and then goes first.
- **Going back does not bring it back.** `obanto rewind` returns to a copy in which the records still are, so the journal keeps which ones went, and they are erased once more before anyone can read them.
- **It costs next to nothing.** Of 100,000 records, looking at all of them takes 0.06 seconds a day, in steps of 6 ms. Erasing 5,000 with their search index takes 0.6 seconds, in steps of 200 records and 25 ms. Without `erase` nothing is looked at.

### The same thing, written another way

Half-width kana, a space in a name, an old form of a kanji: these are not questions of meaning, and no AI should have to try six spellings. So what can be evened out by a table is, once, when a record is written (`fold()` in src/fold.ts). Whether two records are one customer is a question of meaning. No table answers it, and an AI does better every year. So Obanto only finds the ones to look at (`similar`, src/similar.ts) and hands them to whoever wrote.

- **It says so and stops nothing.** A question before each second Tanaka would be answered with yes without reading, and a program has nobody to ask. The record can be undone, so it is saved, and the answer has what is needed to judge.
- **It names nothing one may not read.** "There is already somebody with this number" is itself a piece of information about a customer. So the ones it names go through the same reading as everything else, by a field that shows there. A visitor is told nothing at all.
- **What is evened out loses nothing.** Any piece of a text is still a piece of what becomes of it, so whatever was found letter by letter is found still. A random test holds it to that. What would find too much is left alone, such as a long vowel left out or a slip of the pen.
- **It costs little.** SQLite cannot do this itself, so the outcome lies beside the record, in the column `plain`, only where it differs from the text. Of 100,000 customers a search that finds nothing takes 0.17 seconds instead of 0.10, a new record 0.43 milliseconds instead of 0.36, and 0.6 with three fields in `similar`. An index finds the ones that look the same, however many there are.
- **An older version may come in between.** It writes records without `plain`. But whichever version opens a workspace takes away indexes it does not know, so a missing one says that an older version was here, and everything is read in again.

### Rules are tried in a copy, and only the rules come back

An AI writes an approval in two steps in a minute. Whether people can work with it, no AI can say beforehand, and undoing a change of rules after a week of work under them helps little. So a workspace can make a copy of itself (`start_trial`, src/trial.ts), in which everything goes on as if it were real. It costs a table entry, not a second installation with keys, devices and AIs of its own, because nobody would set that up for a try.

- **The copy is only reached through the real one.** Whoever calls is checked there, and handed over with their name and roles. So a copy has no keys to give away, a passkey works at the same address, whoever is shut out is shut out of both at once, and an AI needs no second connection. One operation, `in_trial`, holds every other, so the tools an AI sees stay few.
- **It is no second way of doing things.** Inside it is a workspace like any other, with its own rules, journal, requests and totals. Only the edge differs (src/copy.ts): messages are held, and what belongs to the real one, such as keys and files, is refused.
- **What may not be got around stays one.** Whoever may read 300 customers a day would otherwise read 300 more in the copy, and what was erased for good would live on there. So each call brings along what the person read today and takes back what was read, and what is erased here goes there before anybody reads there again. If the copy cannot be told, nobody gets in.
- **Fields are left out before they leave.** Not hidden in the copy, where the next rule might show them, but never sent.
- **Copying holds nobody up.** Records go over a page at a time. Triggers note what is written meanwhile, whoever writes it, and that goes over once more, until nothing is left. 100,000 records take 7 seconds in steps of 40 ms, and an operation in the copy takes 0.2 ms longer than here. A workspace without a trial does nothing for it.
- **Only the blueprint comes back, by comparing three.** The one both began with, the one here and the one there. What only one side changed is taken, a renamed field is followed, and where both differ nobody guesses. What comes out goes through `apply` like a blueprint somebody sent. Merging records was never considered: which of two invoices with the number 48 is right is not for a program to say.
- **It goes by itself.** A copy that everybody forgot is a second pile of personal data. So it always has an end, and even when the real workspace is gone, the copy deletes itself a day after it.

### Apps are made elsewhere, and only sign in here

Obanto does not host applications. A company builds its own dashboard with whatever it likes, and the workspace answers two questions for it: who is this, and what may they do here. The entrance is OpenID Connect, because every language has a library for it. Which apps there are stands in the blueprint, so one place says who gets in and one line shuts it.

An app acts for a person, but Obanto cannot see whether the person really pressed something there. So it may do what an AI may: work within the role, wait where a confirmation is set, never approve. There is no client secret. PKCE and the fixed addresses in `returns` do that work, and nobody has a secret to lose.

### No dashboard, and designs apart from the data

From 0.10 to 0.35 there was a dashboard: a frame for small pages an AI made, with rules of its own for what each may read and do. It is gone. AIs build whole apps by now, and those sign in here with the same rights. What stays is one page with what waits for a person, because an answer must not depend on an app, and notices, because an iPhone takes them only from a page on its home screen.

What a better AI does not know by itself is how people go on: they like a view and want it with other data. So the text for AIs says to keep the design apart from the data. How it is drawn, and with what, is up to the AI. Where designs are kept is up to the people: an ordinary collection does it, and the core needs nothing for that.

### Showing who you are once at the start, then in the conversation

Opening a page for every confirmation would bring back a screen. So we split two things.

- **That the person is there** is checked with a passkey on their device (whatever unlocks it: Face ID, a fingerprint, a PIN), once at the start of the work. Connecting an AI with a passkey counts as that once.
- **That they approve this change** is answered every time, in the conversation. MCP elicitation lets the app, not the AI, ask the person directly.

It stays open for 8 hours after the person's last answer (`session`), and at most 24 hours after the device check (`sessionMax`). What the AI does never extends it. It only counts for that one connection, not for another AI of the same person. "Lock it now" ends it at once.

The page with what waits (`/notify`) goes by the same rule. Showing there who you are counts as that once, so the page of a request then takes a press in that browser, for as long as an answer in the conversation would do. The browser stays signed in for 30 days, but that alone decides nothing.

The workspace writes the question from the recorded change. The reason an AI gave is marked as the AI's words, and line breaks and invisible characters in values are removed. A question that is too long to read there, or that contains something the one who asked may not see, goes to the page. An answer only counts for that connection, that call and that one request, and nothing runs if the data moved. The journal records whether it was approved on the device (`faceId`) in the conversation (`chat`) or with a press on the page (`page`).

These need the device even while it is open:

- what nobody can take back: erasing for good
- making keys and invitations. Only the approver may see them, and in the conversation the AI would too
- (While a workspace is being set up, the blueprint changes freely: until a record was ever written or a device registered, there is nothing to protect and nobody who could answer. The next line holds even then.)
- loosening `session` `sessionMax` `faceId`. The weaker side of a protection must not remove it
- actions and collections the workspace marked `faceId: true`

**The weak spot.** While it is open, a press on the page is made by whoever holds the unlocked device, or by an AI that controls its browser. And answers in the conversation come through the AI's app. We rely on the app honestly asking the person. An AI that can read the key of the connection and send requests by itself, such as one that controls your computer, could fake an answer while it is open, and the workspace could not tell. That is why it ends, belongs to one connection, is marked `chat` in the journal, and why changes to data can be undone. Where that is not enough, set `faceId: true`. An AI cannot fake a passkey.

The command line keeps its key in a file such an AI can read. So `obanto login` never opens the conversation: what needs a person always goes to the page.

Apps that cannot ask, and older versions of MCP, get a link, and the person decides on their device each time. An AI saying "they approved" never moves anything.

### On the device it is the person that counts, not a screen

The page shows one request. It has no list, no menu and no login. Approving takes the passkey of a registered device, or a press where that device just showed the person.

The AI that asked can see the link too. It can open the page, but without the owner's device and the owner it cannot make an answer. The signature is tied to that request and to approving or declining it, expires in 15 minutes and works once. If the change contains something the AI may not see, the page checks the person first and shows it after.

Whoever runs Obanto can change how the page looks, or replace it, [in code](pages.md). It is not in the blueprint, because then an AI could change, by conversation, the very page the person trusts.

A simple condition is shown in words with the labels of the workspace, next to how it is written. If it cannot be said exactly, only the expression is shown. A person approves what they read, so an almost right sentence would be worse than none.

### English first, and the language of the person

What programs and AIs read is in English. What people read, on pages, in confirmations and on forms, follows their device, from one catalogue in [`src/messages.ts`](../src/messages.ts). English is the base and Japanese comes with it. Missing words fall back to English. The labels in a blueprint belong to the workspace and are never translated.

### No plugins

femtocms was made for websites. The core of Obanto does not know what a website is. It has collections, rules, actions, confirmations and a journal, and works the same for bookings, stock and claims.

Websites are made outside. Until 0.34.0 a plugin, `site`, served them from the workspace, with marks of its own for lists and forms. We let AIs build twelve sites, half with it and half without. Nothing leaked and every form worked either way, because the core sees to that, and pages were as quick. What it saved was writing, and that is what AIs get better at. One thing they could not do as well by themselves was to send old addresses on, so that is in `get` now. The rest was taken out.

With `site` gone nothing used the way to add code to the engine, so that went too. What people would add has a better place. Rules, actions, times and messages belong in the blueprint, where they can be tried first and taken back. Screens and everything that talks to other services belong in an app outside, which signs people in with the workspace and uses the API. Such an app is the person's own: an upgrade of Obanto does not touch it. Code inside the engine did not have that, since `obanto upgrade` stops at a copy that was changed.

It also keeps the line simple. No page that an AI wrote for visitors comes from the address of the workspace, where it could pose as a login and use the person's Face ID to approve.

### Versions and what comes next

The journal keeps every version of every record, in any collection, so going back needs no extra tables. `undo` puts back the fields a change wrote and nothing else. Only who changed the same fields since stands in its way, and one function decides that for undo, `version` and prepared changes (src/since.ts). `restore` puts one record back to the version you choose, even when others changed it since. It writes a new version by the usual rules, so it can be undone, and a state or an approval stays as it is, because only an action may change those. Whoever may change a record may read its history, in the fields they may read. The whole journal is a separate permission.

The next version is not a second copy with a draft flag. `prepare` keeps a list of changes: edits, new records, deletions, actions. They are tried at once and rolled back, so a mistake shows now. The live records stay as they are for everyone. `release` does the whole list in one transaction, by the same rules, permissions and approvals as if someone did it now, or at a time that was set. This fits an article, but as well a price list or terms that must switch together at midnight. If someone changed the same field meanwhile, the release stops instead of overwriting it. Undoing a release puts the list back, ready to be corrected.

A preview works the same way. Every request through a preview link does the changes, answers as a visitor would see it at that time, and rolls back. Lists, sums, search and forms need no special case, and what is typed into a form there is not kept. The link is signed, ends by itself, and ends with the release. A person who opens it sees before and after side by side. A site or an app that asks the same address shows its own pages as they will be.

### Several AIs at once

Writes go one after another, and `version` catches a change made on top of an old reading, field by field: two who correct different fields of one order do not disturb each other, and each hears what the other did. That keeps the data right, but not the work: two AIs could still both rewrite the same text. Three small things in the core cover that.

- **Who.** The journal keeps the app and the conversation next to the member, so two AIs with one key are still two. The app names itself, so this is for telling them apart and never for permissions.
- **News.** `describe` ends with what others changed since this connection last looked, and `catch_up` returns the same later. The workspace keeps the place. An AI forgets when a conversation ends, so it is the wrong one to ask. The news is a few lines, grouped, and has only what the role may read.
- **Notes.** A note says what is left to do, on a record or in general. `take` makes the same note a hold for at most 8 hours. Until it ends, no other AI can write to that record. It ends by itself, because an AI can vanish in the middle. People, visitors and jobs are never held up: an AI must not be able to close the workspace to customers.

A note is data. It never counts as an instruction or an approval, and the AIs are told so. There is no message box between AIs. What one leaves for another belongs to the record it is about, where the person can also ask to read it. For work with states, people and dates, write a collection of tasks.

### Speed

An expression becomes one SQL query, so a list does not query again for every row. Tests check SQLite's query plan to make sure indexes are used.

A rollup is kept, not counted: reading the stock of a product takes the same time after ten movements and after 50,000. SQLite's triggers take away what a record gave before and add what it gives now, whatever writes it, in a small table beside the collection (src/totals.ts). For the record itself this is no change, so it gets no version and nobody is asked. A sum is kept in two whole numbers, before and behind the point, because decimals added and taken away again leave a trace. When the largest or smallest goes, the next is looked up in an index. A rollup that looks at the clock, follows a reference or has a `via` with several values can change without its records changing, so it is counted when read, with the same outcome. `keptOf()` in src/expr.ts decides. After everything any test does, each kept total is compared with counting afresh.

A field with several values, such as the tags of an article, cannot have an index. Its values are kept in a table of their own, which SQLite's triggers write together with the record, so undo and imports cannot miss it. Looking for a rare value begins there. For a value that thousands of records have, going along the order of the list finds the first page sooner, so that is what happens then.

Everyday operations ask the database a fixed number of times, however many records there are. A test counts the statements and fails when one of them would read a growing table from end to end.

Searching for words uses an index of character pairs, because Japanese has no spaces and many of its words have two characters. The index only narrows down the candidates. It holds the words as they are evened out (see [The same thing, written another way](#the-same-thing-written-another-way)). The query itself still checks the words in the fields the reader may see, so an index that is behind can never show what it should not. When one is added to a workspace with many records, it is filled in small batches in the background, and search works without it until then.

### References that find their record

The price of the day and the bill of the month follow from other fields. Before there was `match`, about half of all `when` in the companies we made up only kept such a reference right, and a case is easily forgotten: a price entered late, a corrected customer, a record taken back. The blueprint now says what fits, and Obanto keeps it so.

- **The id is stored,** like that of any reference, so indexes, totals and rights work on it as on others. Working it out at every reading would cost that again and again, and no total could be kept over it.
- **What a change concerns is known, not guessed.** Compiling a `match` says which fields it reads, on both sides and behind references. From the changed records Obanto goes back along those ways, set by set, to the records whose link may move, and looks for all of them in one question. So a late price for 300 orders asks the database as often as one for three.
- **A link that moves is no act of somebody.** It asks nobody, needs no right, and stops at no record that someone holds. It is in the journal, since the record says something else now, but undoing it is not a question: once the cause is taken back, it moves back by itself.
- **What it cannot do is refused when the blueprint is checked:** look at the clock, or hang on itself.

A test makes up workspaces and works out by itself, without the engine, where every link has to point after each write, undo and change of the blueprint.

### What is closed stays

A sent bill must not move, and it can in four ways: someone changes it, someone changes an order in it, an order comes or goes, or a price it reads from elsewhere is corrected. Rules catch the first and miss the others. So `lock` says when a record is settled and what belongs to it, and Obanto holds all four.

- **It is judged where every change passes,** by how things were before. No operation, action, import or undo has a check of its own, so none can lack one. A test tries every operation against closed records of made-up workspaces, and compares what they show before and after.
- **What a closed record shows is stored at the moment it closes,** in one column of its row. A computed field takes the stored value first, wherever it is read, so lists, totals and exports cannot differ. Only closed records pay for it. The totals of open ones are kept as always.
- **What goes on moving is not a list somebody keeps.** Compiling a formula says what it reads: the clock, a field that may still change, or records that do not belong to it. Everything else stays.
- **Opening is a change of its own.** If one change could open, correct and close again, every action could go around the lock without a trace anybody would look for.
- **An opening remembers what it opened.** What was sent cannot be worked out again once a price is corrected, so taking the opening back puts back what was stored. A blueprint cannot be taken back like that. So a `lock` that lets go of closed records asks a person first.
- **Erasing for good still erases.** The words that came from an erased record go out of what closed ones keep. Numbers stay, because a corrected price would otherwise come into a sent bill by this door.

### CSV

Every business has a file from Excel, so reading one is part of the core. The AI decides what goes where, and never carries the rows: it would be slow, cost its context, and drop some.

**One transaction, in pieces.** Writes go one after another here, so 100,000 rows in one database transaction would stop everybody for ten seconds. An import is one change in the journal instead. First every row runs through the same code as any other write, a batch at a time, and each batch is rolled back. Only when all fit are they written, again in batches, under one transaction id. The place it reached is stored with each batch, so it goes on after a restart. If a row that did fit no longer does, because someone changed something in between, the import takes itself back. The price is that for some seconds others can see a part of it. Up to 200 rows are one batch, and nobody sees a part.

**The write limit** stops an AI that repeats itself. It counts an import as one write for every 500 rows, the same as records created in one call, and counts them before the first row is written.

**Reading what people write.** Numbers and dates are read the way they stand in files from Excel and older systems, Japanese eras included. What could mean two things is refused, with its line, because a wrong date that looks right is worse than a question. The reader is our own, about 100 lines. The tests compare it and the writer with three well-known libraries on awkward and random tables.

## Shape

```
websites and apps
  │  as a visitor without a key, or with a key or a sign-in
HTTP    MCP    CLI
  └──────┴──────┘
        ops.ts        the table of operations; every entrance goes through it
          │
        workspace.ts       permissions, reading, transactions, rules, requests
          │   its parts, each saying what it needs of the workspace:
          │     design.ts   the blueprint and its changes    past.ts      journal, undo, versions
          │     drafts.ts   prepared changes and previews    eraser.ts    erasing for good
          │     people.ts   members, keys, devices           team.ts      working at the same time
          │     shelf.ts    files on record
          │     jobs.ts     scheduled work                   post.ts      messages and the inbox
          │     events.ts   what else sets off an action
          │     batches.ts  imports, batch by batch          phones.ts    notices on the phone
          │     overlap.ts  taking the same time             links.ts     references that find their record
          │     locks.ts    what is closed                   since.ts     what others changed meanwhile
          │     worse.ts    whether a broken rule gets worse   changes.ts   what is not over yet
          │     requests.ts who decides, and what they see   listing.ts   the list of all changes
          │     reads.ts    who read what, and how much is enough
          │     expiry.ts   what is erased by itself, and when
          │     similar.ts  what looks like something that is there
          │     trial.ts    copies for a trial               copy.ts      what such a copy does itself
          │     arrival.ts  moving into an empty workspace, part by part
          │     stacks.ts   old journal entries in files
          │     cold.ts     records that are done with in files
   blueprint.ts → what may be written · rights.ts → who may · reach.ts → what comes out to whom
   fold.ts, search.ts → words, however they are written
   expr.ts → SQL      expressions · schema.ts, tables.ts, totals.ts → tables, indexes and the totals kept beside them
          │
   SQLite (node:sqlite, or a Durable Object on Cloudflare)
```

- **One workspace is one database.** Writes go one after another in synchronous transactions, and nothing comes in between. The writes of one workspace cannot be spread out. For the work of a small business we chose being right.
- **A record is one JSON column, and SQLite reads the fields out of it once.** What is written is `data`, a record as it is. Beside it each field with one short value has a column that SQLite makes from `data` itself (src/tables.ts), so looking through 100,000 records does not read through 100,000 pieces of JSON: two to three times faster. The two cannot differ, and nothing has to be moved when a field comes, goes or gets another type. In a table with more than 1,000 records a new field is read from `data` each time instead, so adding one writes nothing. Lists, fields with several values, long text and what is beyond 60 fields stay in `data` alone.
- **An old address is found in the journal.** It knows every earlier value anyway, so a small index over the entries that changed such a field is enough. Only when entries move to the archive are the earlier addresses in them kept in a table, `former`, since a visitor must not set off the fetching of files. `purge` forgets them in both. A visitor hears of the new address only when they may read the record as it is now. What it was called while they could not see it stays unsaid, since a working title can be a secret.
- **What is old can live outside the database, and nobody has to know.** With `archive` the oldest entries of the journal go into files of up to 5,000 (src/stacks.ts), about eighteen times smaller. For each the database keeps one row: its time span, its hash, and a small filter that says which records may be in it. Whoever asks for something old runs into `Fetch`, the files are fetched, and the same question is asked again with their entries laid into the journal, in a transaction that is taken back. So permissions, undo and versions have no second way for old things. The files are ordinary files of the workspace, so moving to another store, exporting and `rewind` know them already. They never change, except that `purge` writes a new one without what was erased.
- **Records that are done with can go there too, and still count.** A workspace fills up with lines and stock moves, not with customers. With `archive.records` they go into files as well (src/cold.ts), and every question is answered as if they had stayed. For each file the database knows the smallest and the largest value of every stored field and a filter of the ids and references in it. Compiling a condition tells what it demands of the record's own fields, and so which files can have some of the answer. Their rows are laid into the table of the collection, the usual question runs, and they are taken out again. So nothing had to learn a second way of reading. What totals got from the records stays in them, since the triggers look away while records move, and the table `carried` has it for when totals are counted anew. A record somebody writes to comes back for good. So whether the condition was a wise one never touches correctness, only speed.
- **What cannot be answered from the archive stays out of it.** Overlaps, uniqueness and references have to see every record at every write, and a `min` cannot be kept while records come and go. Such collections are refused when the blueprint is checked. An exact rule that says no is better than one that is slow at every sale.
- **Waiting for a file is not an error anyone handles.** `Fetch` is no `ObantoError`, so whatever turns a refusal into a note, a retry or an "Item 3:" lets it pass, up to `reaching()`, which fetches and begins again. What was written before is taken back with its transaction or known as done. When a file cannot be had, whoever asked for it hears an ordinary refusal, so a store that fails stops one job and not all of them. Whoever asks a workspace something goes through `reaching()`. What visitors read of the archive counts toward the time they have.
- **One thing is lost when going back.** When the whole database goes back to before a record of the archive was erased for good, the record stays erased, but totals that counted it then count it still, since nobody knows any more what it said.
- **Going back as a whole is not an operation.** `obanto rewind` takes the database back with the point in time recovery of Cloudflare. It undoes the work of everyone, so it belongs to whoever runs the installation, and it has to work when the workspace does not open and no passkey can be checked. The command puts a secret on the Worker, which only the holder of the account can do, and takes it away again. What must not come alive again (who may come in, what was erased, what was sent) is written down in a second object before, and applied when the database opens there, before anything else happens. See src/rewind.ts.
- **Messages are queued in the same transaction as the change.** There is never one without the other. On rare occasions the receiver gets the same message twice. Each carries a signature in `Obanto-Signature`.

## What it does not protect

- Anyone who can touch the database file or `.obanto/keys.json`.
- What `purge` or `erase` took out stays in earlier exports, and in the point in time history of Cloudflare for 30 days. `obanto rewind` erases it again. The database file and its log on your own computer keep nothing.
- The copy of a trial holds what was copied, unless fields were left out. Whoever may read it there reads real data.
- Anyone who has the owner's key can do everything.
- Adding `rules` does not fix older records. They are checked the next time they are written.
- In places with daylight saving time, every date in an expression uses the offset of its own day. A time that is skipped counts on from before the change, and one that comes twice is the first.

## What it leaves out

Besides bookings, we ran seven kinds of work through the blueprint alone: stock, claims, a website, film projects with review of drawings and films, attendance, customer support and inspections of equipment. What was missing for several of them went into the core, such as `noOverlap` and changing many records in one call. These stay outside, on purpose:

- **Opening the content of files.** Obanto keeps films and drawings, streams them, and holds remarks with a time in them. It does not convert films, show CAD drawings, or read what is on a picture. The AI, or a service that a webhook tells, does that.
- **Steps that wait.** Each thing that runs by itself runs one action, at once. What takes days, such as a reminder three days after an offer, is a state on the record and a job that looks for it. So it can be seen, corrected and undone like any record, and nothing invisible is under way.
- **Sending mail or messages itself.** A webhook hands over each event once it is stored, and the service of your choice sends it.
- **Rules within the rows of a `list`.** A list belongs to its record and is not summed or checked row by row. What needs that, such as a measured value against its limit, gets its own collection.
- **A stored amount for every day.** How many rooms or bicycles are taken on a day is counted from the bookings that touch it. With 5,000 bookings ahead for one kind of room that takes about 1 ms for a booking and 3 to 6 ms to look through 60 days, so a table with a line for each day would add work to every write and gain nothing one notices. When stock will run out, given what is planned, an AI works out from the plans themselves.
- **Holidays and wage law.** Hours, breaks and overtime above a number are expressions. Premiums for nights and public holidays differ by country and change, so they are computed outside from `summarize`, or go into a collection of the workspace's own.
- **Repeating appointments.** The AI creates the coming ones as records, up to 500 in one call. Each can then change on its own.
- **Several workspaces in one query.** One workspace is one database.
