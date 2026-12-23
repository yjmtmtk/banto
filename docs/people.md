# People and keys

[日本語](ja/people.md)

There is no screen for this. Say it to your AI, and approve on your device.

| Say | What happens |
|---|---|
| "Add Mr. Sato at the front desk" | One request to add and invite. After you approve, the page shows a link. Pass it on to Mr. Sato |
| "I want to use my computer too" | A link for another device of yours |
| "Who can get in?" | People, AIs, their roles, devices, and when keys end |
| "Mr. Sato is a manager now" | The role changes after you approve |
| "Mr. Sato has left" | All devices and keys of Mr. Sato stop at once. The history stays |
| "I lost my old phone" | That device stops. See [When a device is lost](pages.md#when-a-device-is-lost) |

## The first person

The owner exists as soon as the workspace is made. `banto init` and `banto deploy` print a link. Open it on your device and register. It works once, within 3 days. After that, `banto invite owner --owner` in the folder of a workspace on this computer makes another, or open `/join` and enter the owner's key.

## Everyone after that

First [put it online](../README.md#on-cloudflare). On this computer only, the link opens nowhere else, and an AI working in the folder acts for the owner, whoever sits there.

- **A link registers one device, once, within 3 days.** It opens nothing else, and only the page of the person who approved shows it. The AI never sees it. Whoever opens it first becomes that person, so send it only to them. If it went to the wrong place, stop the person or the device.
- **The role decides everything**: what they see, what they may change, what they may approve. Roles are in the blueprint. Ask "what can the front desk do?" before you invite.
- **Inviting always needs your device**, also while you answer in the conversation. An AI must not let anyone in, itself included.
- They then connect an AI of their own to `https://your-workspace.example/mcp` and confirm it is them. That AI can do what their role allows.
- The workspace needs an owner. The last one cannot be stopped or given another role. A second owner is wise.

## People without an AI

Everyone who registered a device has a dashboard at `/dashboard`. It holds their shortcuts: small pages for work done over and over, such as counting stock or clocking in. An AI makes them once, and nobody needs an AI to use them. A manager can make some for the whole team, and someone with an AI can make their own. Say "make a shortcut for counting the stock, for everyone at the front desk".

- They open it with the device they registered. It stays open for 30 days on that device.
- A shortcut does what the role of whoever opens it allows, and no more. What needs a confirmation needs it there too.
- What waits for this person's confirmation stands at the top, and notices are turned on there. Added to the home screen, it is one icon for all of it.
- **One device, one account.** A tablet everybody uses is a member of its own, such as "Shop tablet", with a role that does what is done there. Invite it like a person and open the link on the tablet. The journal then says that the tablet did it. What must have a name, people do on their own phone.

## Someone who builds, but does not own

A person can have the role `banto`, the one of the AI that runs the workspace: "make Ms. Mori someone who may change how it works". They and their AI see all records and may change the blueprint. People, keys and wider rights still go to the owner, and so does whatever asks a person.

## Programs

A program gets a member of kind `agent` with a role of its own, and a key: "make a key for the till that may only add sales". The page shows the key once. See [Using a workspace from a program](rest.md).

For an AI: `invite` with `member`, `name` and `role` for someone new, `member` alone for one who is there, or `people` with up to 20 of these for one approval. `save_member` changes a role or stops someone (`disabled`), `revoke_key` stops one device or key, `members` lists all.
