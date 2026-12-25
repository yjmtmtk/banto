# Plugins

[日本語](ja/plugins.md)

The core of Banto is collections, rules, actions, confirmations and the journal. Plugins add everything else.

- Whoever runs Banto **installs** a plugin, by listing its code in `src/plugins.ts`.
- The workspace **uses** it, by writing its name and settings in `plugins` of the blueprint. Remove them and it stops. That takes one conversation, and earlier revisions can be restored.

## Included

| Name | What it does |
|---|---|
| [`site`](plugins/site.md) | Serves a website at the workspace's URL. Puts lists and forms on a site you already have, in the browser or before a server of its own answers |
| [`view`](plugins/view.md) | Shows records on a screen with ready-made displays: 86 kinds, such as numbers, tables, charts, boards, calendars, Gantt charts, maps, floor plans, organisation charts, invoices, labels with QR codes. Someone says "show me", and their AI gives them a link |

The core with `site` is called **Banto CMS**. It is not another product, just the name of the combination that `banto init --preset news` starts with.

## Make one

```ts
import type { Plugin } from "../plugin.ts";

interface Config { collection: string }

/** Shows how many records are public, at /status. */
export const status: Plugin<Config> = {
  name: "status",
  summary: "Shows how many records are public, at /status",
  guide: "Write `{ \"collection\": \"news\" }`.",
  check(config, bp, bad) {
    if (!bp.collections[config.collection]) bad("collection", "there is no such collection");
  },
  changes: (before, after) => [{ path: "", kind: !before ? "add" : !after ? "remove" : "change", careful: false }],
  fetch(host, request, url) {
    if (url.pathname !== "/status") return null;
    return Response.json(host.visit("summarize", { collection: host.config.collection }));
  },
};
```

Add it to the array in `src/plugins.ts`. The types, and what each part is for, are in [`src/plugin.ts`](../src/plugin.ts).

| Part | What it is for |
|---|---|
| `summary` `guide` | Tell an AI when to use it, and how |
| `check` | Returns mistakes in the settings, with their place, before `apply` |
| `inspect` | Checks something made outside the workspace, such as a page on another site, for the operation `check` |
| `notes` | Points out what is not a mistake but will not work as meant |
| `changes` | Says what changed and whether to ask a person. Without it, every change asks |
| `describe` | A summary of the settings for AIs |
| `page` | The path where visitors find one record. Preview links open it |
| `shows` | Files it shows to everyone. It hears their type too, so that it opens nothing else |
| `names` | The text fields its addresses go by. `host.former()` then finds the record that had an earlier value |
| `cards` | Makes cards of the dashboard from a few lines an AI writes in `view`, so that it writes no HTML. `show_view` is there once a plugin in use has this |
| `commands` | Commands for whoever runs the workspace, such as `banto map`, for what is too large to go through an AI |
| `fetch` | Answers HTTP. What it marks `public` in `Cache-Control` is sent to every visitor for that long, so it may depend only on the address |

## Lines it cannot cross

The core enforces these. It does not trust the plugin to.

- Data is only read and written with `host.visit()`, as a visitor without a key. What the `public` role does not allow does not work. A card says what it reads, and the core reads that with the rights of whoever opens it. Cards of a plugin cannot write.
- Paths of the core, such as `/api` `/mcp` `/ask` `/join` `/oauth` `/files`, cannot be taken.
- The core puts `sandbox` on every response. Pages of a plugin cannot reach the passkeys that approve.

This protects the workspace from settings, and from HTML an AI wrote. The code itself runs in the same place as the workspace, so install only what you trust.

For now a plugin has settings, HTTP, cards and commands. Adding tools for AIs will come when needed. Sending messages out is `hooks` in the core, and receiving them is `inbox`.
