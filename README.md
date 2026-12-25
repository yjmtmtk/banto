# Banto

[日本語](README.ja.md)

**AI runs it. People decide.** A small business backend that works from a single blueprint. A *banto* (番頭) was the head clerk of a Japanese merchant house, who ran the shop for its owner.

Bookings, stock, news, expense claims: you run them by talking to an AI. **There is no admin screen.** Ask "what is free tomorrow?", "cancel the Smith booking" or "add a phone number field", and it is done.

It only checks with you when needed. Everyday work does not ask, because every change can be undone. It asks when you said so, such as "check with me on refunds over 50 dollars", when something cannot be undone, and when the AI would give itself more power.

<img src="docs/ask.png" width="320" alt="The confirmation page: the reason the AI gave, what would change, and buttons to decline or approve">

You answer in the conversation. Once at the start you show it is you, the way you unlock your device: Face ID, a fingerprint, a PIN. After that the AI's app asks "approve this change?" and you answer right there, until 8 hours after your last answer or 24 hours at most. The small page above only opens that first time, when a key is made, or when the AI's app has no way to ask.

## What it does

- **One blueprint decides everything.** The shape of the data, the rules, the actions and who may do what are one JSON. An action you write works over HTTP, MCP (the tools of an AI) and the CLI, with no code and no deployment.
- **The AI can change the workspace too.** Ask for a new field and it edits the blueprint. Ordinary changes do not ask, because you can go back. It asks before giving a role more, or loosening a confirmation you set.
- **You set confirmations by talking.** Say "check with me on refunds over 50" and the AI writes `"ask": "input.refund > 50"` on the action. Smaller refunds go through. Saying so removes it too, after one confirmation. If the data moved after you approved and the outcome would differ, it does not run. No AI can approve, whatever its role.
- **It does not store counts.** Seats left and stock are computed every time. Write `left >= 0` and you never go over capacity, even with bookings arriving together.
- **A journal.** Who changed what, when and why, and every change can be undone.
- **Go back, or prepare what comes next.** Any record returns to any earlier version, also after later changes, and two versions can be compared. The next version of a page, new prices or new terms can wait while the current ones stay in use. A private link shows how it will look, and everything switches in one go, now or at a time you set.
- **Several AIs at once.** The journal tells Claude Code from Codex, even with the same key. Each AI hears at the start what the others changed, and can leave notes on a record or take work for a while so that two do not do the same thing.
- **Files of any size.** Films and drawings go up in parts and go on after a stop. They live in R2, a folder, or any S3-compatible store such as Backblaze B2, and what nobody uses any more clears itself. See [Files](docs/files.md).
- **CSV in and out.** Give the AI a file from Excel or an old system. It says which column goes where, tries every row first, and lists what does not fit by line. Banto carries the rows, not the AI: 100,000 take about 15 seconds, and one undo takes them all back. See [Bring records in](docs/guides/import.md).
- **Work that does itself.** "On the 1st at 9, charge the monthly fees." "When stock falls below 5, make an order." "When Stripe says it is paid, confirm the booking." A time, a change or a notice from another service sets off an action, and a confirmation you set holds there too. See [What runs by itself](docs/blueprint.md#what-runs-by-itself).
- **People work through their AI, or without one.** Whoever is invited can connect an AI of their own, which does what their role allows. For work done over and over, an AI makes a shortcut: a card on the dashboard of one person or a whole team, which they press without any AI. See [People without an AI](docs/people.md#people-without-an-ai).
- **Your own apps, the same sign-in.** A dashboard you build elsewhere can let people in with this workspace, and work with the records as each of them may. See [Sign-in for your own app](docs/rest.md#sign-in-for-your-own-app).
- **Plugins add uses.** The core only has what every kind of work needs. Serving a website is a plugin that a workspace adds if it wants one.
- **Your language.** Pages and confirmations follow your device, in English and Japanese, and you can [add others](docs/pages.md). You talk to the AI in any language.
- **Runs where you like.** The same engine runs on Node.js and on Cloudflare. It has no runtime dependencies.
- **Stays fast.** Permissions and computed fields become one SQLite query, and rollups get their own index. See "Speed" below.

## Start

Ask your AI, one that can run commands on your computer, such as Claude Code or Codex:

> Use https://github.com/yjmtmtk/banto to set up bookings for my pottery classes. Follow "For the AI" in its README.

Say what you want to keep track of in your own words. You type no commands and copy no keys.

### For the AI

You need git and Node.js 22.18 or later. There is nothing to install.

1. **Get the engine**, in a place that stays: the workspace runs from it. Skip this if it is there already.
   ```sh
   git clone https://github.com/yjmtmtk/banto ~/banto
   ```
   Below, `banto` means `node ~/banto/src/cli.ts`.
2. **Open a workspace.** If the person already has one online, use [login](#from-the-command-line) instead. Otherwise make a folder for it, outside the engine:
   ```sh
   banto init ~/my-workspace                      # empty
   banto init ~/my-workspace --preset booking     # or start from booking, stock (stock and orders), approval (expense claims), news (a website)
   ```
   A preset is for when nearly all of it fits as it is. Otherwise start empty and read it as an example: `blueprints/`. `--lang ja` gives it in Japanese.
3. **Work in it now.** You do not have to wait for a connection: every operation is a command in that folder. Start with `banto guide start`, which says how to talk the workspace into shape.
   If the person asks to bring Banto up to date, run [`banto upgrade`](#upgrade) in that folder. In a copy from before 0.2.1, run `git pull` in `~/banto` first.
4. **For next time**, Claude Code finds the workspace by itself when it is started in the folder (`.mcp.json`). For other AIs, register `node ~/banto/src/cli.ts mcp --dir ~/my-workspace` as an MCP server over stdio.
5. **Tell the person** what you made, how to come back to it, and that everyday work asks nothing. The first thing that needs them, such as an invitation, prints the link that registers this computer. A workspace kept on this computer opens only there: to let other people in, it has to go online first. That is done [on Cloudflare](#on-cloudflare), when they ask for it. Then stop: no list of what else could be done.

**Do what was asked, and stop there.** No closing offers, tips or suggestions. Bring something up unasked only when staying silent would do real harm: lost data, wrong money, a broken promise, or private things seen by others.

**When a person has to answer**, a command prints a link and the command that waits for it. Show the link, run that command at once, and go on with the original work when it returns. Never ask them to tell you that they approved. If nobody answered within the time it waits, run it again, in the background if you can.

Never use `--owner` to approve, or read `.banto/keys.json` to get past a confirmation. It is there for the person to decide.

## From the command line

```sh
cd ~/my-workspace
banto create sessions title="Indigo dyeing" "startsAt=2099-05-01 10:00" capacity=6 price=60
banto find sessions --where "left > 0"
banto delete sessions <id> -m "wrong day"          # does not ask
banto undo <id>                                    # and it is back
```

For a workspace on the internet, from any folder:

```sh
banto login your-workspace.example
```

It gives a link and a code. The person opens the link on any device, best the phone they registered, checks the code and confirms it is them, the way they unlock the device. No key is shown or copied. `banto login your-workspace.example --wait` returns as soon as they have answered. The command line then acts as an AI: it can do what the role allows, a person still decides what needs deciding, and it ends after 90 days or with `banto logout`. The key is in `~/.config/banto/`, readable only by you. Programs without a person use `BANTO_URL` and `BANTO_KEY`.

## Connect an AI from afar

A workspace on the internet also works with AIs such as claude.ai and ChatGPT. Put `https://your-workspace.example/mcp` in as the URL of a connector and a page asks for permission. On a registered device, unlocking it is enough. The AI gets a key that only works for MCP and expires in 90 days. Even with the owner's permission, it acts as banto.

Then just say what you want to keep track of. The AI reads how to write a blueprint by itself.

## Plugins

| Name | What it does |
|---|---|
| [`site`](docs/plugins/site.md) | Serves a website at the workspace's URL: pages, forms, RSS, sitemap. Also puts lists and forms on a site you already have, in the browser or before a server of its own answers |
| [`view`](docs/plugins/view.md) | Shows records on a screen without anybody writing HTML: 86 kinds, such as numbers, tables, charts, boards, calendars, Gantt charts, maps, floor plans, organisation charts, invoices, labels with QR codes. Say "show me this month's orders", and your AI gives you a link |

Ask for a booking site and the AI adds `site` to the blueprint and writes the pages. When you no longer need it, remove it. Neither touches your records.

The core with `site` is called **Banto CMS**. To start that way, use `banto init --preset news`.

To make your own, see [Plugins](docs/plugins.md).

## On Cloudflare

```sh
banto deploy
```

Run it in the folder of a workspace. It signs you in to Cloudflare, makes the Worker and the place for files, copies everything the workspace already has, and shows a link for registering your phone. After that, Claude Code in this folder works with the workspace online. So do the commands you type in it; `--here` reaches the copy that stayed on the computer.

- `--name` chooses the name of the Worker. A Worker that already has this name is never replaced.
- `--temporary` tries it without an account. The workspace goes away after an hour unless you keep it.
- Files live in R2, which needs a payment method in the Cloudflare dashboard, or in [another store](docs/files.md#where-files-are).
- What to do [when a device is lost](docs/pages.md#when-a-device-is-lost), and how to register a second one before that.
- To deploy from GitHub instead, connect your copy of this repository in the settings of the Worker (Settings → Build). Every change on `main` is then deployed. The first time, set a secret `BANTO_SETUP` of 16 or more characters, and open the workspace with `BANTO_URL=https://your-workspace.example BANTO_KEY=the-secret banto open`.

`banto export workspace.json --owner` and `import` move a workspace anywhere else, files included.

## Take everything back

One mistake is undone with `undo`, and an old version of a record comes back with `restore`. When a lot went wrong at once, the whole workspace can go back to any moment of the last 30 days, because Cloudflare keeps that history. Whoever holds the Cloudflare account runs it in the folder the workspace was deployed from, and nobody else can: neither a key of the workspace nor an AI connected to it. It also works when the workspace no longer opens.

```sh
banto rewind --to "2027-01-31 09:30"         # shows what would go away, and changes nothing
banto rewind --to "2027-01-31 09:30" --yes   # does it
banto rewind --back --yes                    # undoes that, within 30 days
```

- The records, the blueprint, the approvals and the journal go back. It stops exactly before the first change after that moment. Where Banto has no note of it, such as for changes made before version 0.13.0, Cloudflare goes by the clock and can be a minute off; the command says so first, and afterwards says which change is the last one still there.
- Who may come in stays as it is now: members, keys, registered devices. A key that was stopped stays stopped. Everyone shows their device again for the dashboard.
- What was erased for good with `purge` or `delete_file` is erased again.
- Nothing is sent or done twice. Messages, notices, jobs and requests that waited at that moment do not go on by themselves.
- What was already sent to others cannot be taken back. A workspace put online a minute ago has no history yet.
- `--name` and `--url` choose a workspace that was not deployed from this folder.
- On your own computer there is no such history. Keep copies of the folder `.banto`, or use `banto export`.

## Upgrade

Tell your AI "bring Banto up to date". It runs one command in the folder of your workspace:

```sh
banto upgrade
```

It shows what is new, tries the new version on a copy of the data, and only then changes over. If the workspace is on Cloudflare it is deployed again and checked, and if the new version does not answer, the one before comes back by itself. Data, keys and registered devices stay as they are.

- `--look` only shows what is new. `--to 0.2.1` chooses a version, also an earlier one.
- Some versions change how data is kept, and then there is no way back. The command says so first, and on this computer it keeps a copy.
- If you changed files of Banto yourself, it never overwrites them. It stops and says how to bring the two together.
- The Banto on your computer follows your workspace: when a command or an AI speaks to a workspace with a newer version, this copy moves up to the same one and says so in a line. The files come only from where the copy came from, never from the workspace. A copy with changes of its own stays as it is.
- A workspace itself never changes its version unasked. Ask your AI "is there a new version?" when you want to know, or run `banto upgrade --look`.
- A workspace you only use through `banto login` is upgraded by whoever put it online, in the folder they did it from.

What changed: [Changes](CHANGELOG.md).

## Speed

Rules become SQL every time and SQLite runs them. These are medians on Node.js 22 on an ordinary cloud machine, without the network.

| Operation | 10,000 bookings | 100,000 bookings |
|---|---|---|
| Read one session, seats left computed | 0.1 ms | 0.1 ms |
| List 20 of 200 sessions, seats left computed | 0.4 ms | 1.9 ms |
| Find sessions with `left > 0` among 200 | 3.7 ms | 27 ms |
| The 50 newest bookings | 0.3 ms | 0.3 ms |
| Book, with the capacity check and journal | 0.2 ms | 0.2 ms |
| Summarize every booking by month | 5 ms | 53 ms |

Search finds a word in 100,000 articles of 1,500 characters in 0.3 to 6 ms, two-character Japanese words included. Without its index that took up to 2 seconds. Collections with a `markdown` field have the index; `"search": true` adds it to others.

Sorting by a field without an index and summarizing everything grow with the number of records. Over the internet, the network usually takes far longer.

## Read more

- [Writing a blueprint](docs/blueprint.md)
- [Files](docs/files.md): sending large ones, clearing up, where they live
- [People and keys](docs/people.md): the first person, inviting others, stopping someone
- [Using a workspace from a program](docs/rest.md): REST, and an OpenAPI description made for each workspace and key
- Guides your AI reads by itself: [setting up](docs/guides/start.md), [bringing records in](docs/guides/import.md) or a whole site over, [making shortcuts](docs/guides/shortcuts.md), and [looking after a workspace](docs/guides/care.md)
- [The pages people see](docs/pages.md): change the look, add a language, build them into your own app
- [Plugins](docs/plugins.md): what is included, and how to make one
- [Why it is built this way](docs/design.md): what it protects, and what it does not

## Where it stands

0.3, just begun. The limits we know of:

- Competing bookings, confirmations, undo, files, jobs, MCP and sign-in have been checked on Cloudflare in production (2026-12-23). It has not run for long yet.
- On your own computer the keys are in `.banto/keys.json`. An AI that can read that folder can read the owner's key. If confirmations must hold, keep the workspace where the AI cannot reach.
- Devices are registered per domain. If you change the domain, register again.
- Whether a picture pasted into a conversation reaches the workspace depends on the AI's app. If not, send it with the CLI or the API.
- Plugins only have settings and HTTP for now.
- Pictures are not resized or converted. Make large ones smaller before sending.

## Development

```sh
npm install
npm test          # Node, HTTP, MCP, OAuth, CLI, workerd
npm run check     # types
npm run assets    # after changing web/, docs/blueprint.md, docs/rest.md, docs/guides/ or docs/plugins/
```

## Licence

[MIT](LICENSE)
