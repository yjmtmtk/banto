# The pages people see

[日本語](ja/pages.md)

Banto has pages for five things only: one confirmation (`/ask/<id>`), registering a device (`/join`), turning on and reading notices on a phone (`/notify`), connecting an AI (`/oauth/authorize`, or `/oauth/device` for the command line), and the dashboard (`/dashboard`), a frame around the [shortcuts](people.md#people-without-an-ai) people had made. Whoever runs Banto can change them **in code**. They never come from the blueprint, so an AI cannot restyle, by conversation, the page a person trusts.

With nothing set, you get the standard pages, in light and dark, in English or Japanese.

## Change the look

Edit `src/pages.ts`:

```ts
export const PAGES: Pages = {
  logo: { src: "https://example.com/logo.svg", alt: "Indigo House" },
  css: ":root { --main: #0b6e4f; --radius: 4px; --font: Georgia, serif }",
};
```

If you start Banto from your own code, pass the same object: `serve(local, { pages })` on Node, or extend `BantoShop` and set `pages` on Cloudflare.

| Variable | What it colours |
|---|---|
| `--main` `--on-main` | The main button, and the text on it |
| `--paper` `--back` | The card, and what is behind it |
| `--ink` `--dim` `--line` | Text, quiet text, rules |
| `--alert` `--good` | Problems, and what went well |
| `--radius` `--font` | Corners, typeface |
| `--scale` | How large everything is, as a factor: `1.1` is a tenth larger |

Text follows what the reader set: the text size of an iPhone, or the font size of the browser. `--scale` multiplies that. Give your own sizes in `calc(var(--t) * 1.2)`, where `--t` is the size of plain text, never in `px`, or they stop following. The shortcuts on the dashboard take over your colours and `--scale`, but not the typeface.

Dark colours apply under `prefers-color-scheme: dark`. If you set colours, set both. To stay light on every device, set all of them once, and `color-scheme: light` with them. Pictures, fonts and styles may come from any `https:` address once you set `logo` or `css`. Scripts may not.

## Add a language

The page follows the language of the person's device. A question inside a conversation uses the language that person last used on a page. Anything missing falls back to English.

```ts
export const PAGES: Pages = {
  languages: { fr: { approve: "Approuver", decline: "Refuser" } },
};
```

The entries are listed in [`src/messages.ts`](../src/messages.ts). Dates and numbers follow the language. Labels in the blueprint are shown as the workspace wrote them.

## Replace the confirmation page

`ask` returns your own page for `/ask/<id>`. Load `/confirm.js` in it:

```ts
export const PAGES: Pages = {
  ask: () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
};
```

```html
<h1></h1><dl></dl><button>OK</button>
<script type="module">
  import { open } from "/confirm.js";
  const request = await open(location.href);
  document.querySelector("h1").textContent = request.view.title;
  document.querySelector("button").onclick = async () => {
    await request.approve();           // the device checks the person, then answers
    location.reload();
  };
</script>
```

`request.view` holds what to show. Every value is text. Put it in with `textContent`, never as HTML.

| Name | What it is |
|---|---|
| `state` | `waiting`. After an answer `done`, `running` (a long import) or `planned` (for its time), or `declined`. `withdrawn`: taken back by the one who asked. `failed`: approved, but it could not run. `prepared`: it changed since, and nobody is asked now |
| `round` | Which question this is, when a change is asked about again with other contents. An answer to an earlier one is refused, and the view is read again |
| `title` `from` `reason` `workspace` | The heading, who asked and when, the reason the AI gave, the workspace |
| `key` | Values the confirmation is about, such as the amount. Show these large |
| `sections` | `{ title, rows, note }`. Each row is `{ label, before, after }`, where `null` means there is none. When a row has `code`, `before` and `after` put a condition into words and `code` is how the blueprint writes it. Show both |
| `stamps` | Rows that only record the current time |
| `changes` | The same changes as raw data |
| `hidden` | `true` when part of it is not shown to the one who asked. Call `request.reveal()` first |
| `session` | How long this approval lets the person answer in the conversation, or `null` |
| `open` | `true` when the person opened the dashboard here with their device lately. `approve()` and `decline()` then need no passkey. Never on another site |
| `registered` | Whether any device is registered here. If not, link to `/join?next=/ask/<id>` |
| `result` | After approval. A new key or invitation is here, once |

`approve({ note })`, `decline({ note })` and `reveal()` throw when refused. Show `error.message`, or for `NotAllowedError` (the person cancelled, or this device is not registered) a link to `/join`. Set your own security headers on the page, and do not let other sites frame it.

What you cannot change: the workspace checks the passkey itself, or that this browser was shown one lately, ties the answer to this request, and refuses if the data has changed so that the result would differ. A page you build can show things badly, but it cannot approve on its own. The person decides from what it shows, so show all of `key`, `sections` and `hidden`.

## Answer from your own app

Name the sites in code, then use `/confirm.js` from there:

```ts
export const PAGES: Pages = { origins: ["https://app.example.com"] };
```

```js
import { open } from "https://your-workspace.example/confirm.js";
const request = await open("https://your-workspace.example/ask/tx_…");
```

A passkey belongs to the workspace's host name. That decides what works:

| Where your screen is | Works? |
|---|---|
| On the workspace's own host, by `ask` or a reverse proxy | Yes, in every browser with passkeys |
| On another site named in `origins`, subdomains included | In browsers with Related Origin Requests: Chrome and Safari. Not in Firefox as of January 2026. Offer the workspace's link as well |
| On a site not named in `origins` | No. The workspace refuses the signature |
| In an iframe | No. Another page could be laid over the button. Open the link instead |
| In a native app | Open the link in the system browser. Native passkey APIs have not been tried |

Another site also needs the workspace on `https` and the standard port, because browsers read `https://<workspace>/.well-known/webauthn` (Banto serves it). Chrome uses at most five different site names from that list. Registering a device always happens on the workspace's own page.

## Which devices work

Any device with a screen lock and a current browser: Face ID, a fingerprint, Windows Hello, or a PIN or pattern. A computer without one can use a phone: the browser shows a QR code. A security key with a PIN works too. The workspace never sees a face, a fingerprint or a PIN, only a signature the device makes.

Where it cannot work, such as a page opened inside another app, the page says so and gives the link to open elsewhere.

## When a device is lost

A second registered device is the easy way back. The page after the first one can make the link, under "Add a second device". Later, ask the AI "I want to register another device", approve, and open the link there.

1. **You have another registered device.** Ask the AI to stop the lost one, and approve. `members` lists devices by name and date. The answer names the AI connections made since that device was registered. They go on working, so stop those that were on it too.
2. **It was the only one.** Open `/join` on a new device and enter the owner's key. It is in `.banto/keys.json` on the computer where you made the workspace, or in `.banto/cloudflare/place.json` if you used `banto deploy`. Then stop the lost device.
3. **The key is gone too.** Whoever runs the server can let the owner back in. Set a secret `BANTO_RECOVER` of 16 or more characters (on Cloudflare: the Worker, Settings, Variables and Secrets), open `/join`, and enter it as the key. It registers one device and then never works again. Remove it afterwards.

Passkeys kept by Apple, Google or a password manager come back by themselves on a new device with the same account.
