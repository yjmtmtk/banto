# People and keys

[日本語](ja/people.md)

There is no screen for this. Say it to your AI, and approve on your device.

| Say | What happens |
|---|---|
| "Add Mr. Sato at the front desk" | One request to add and invite. After you approve, the page shows a link. Pass it on to Mr. Sato |
| "I want to use my computer too" | A link for another device of yours |
| "Who can get in?" | People, AIs, their roles, devices, and when keys end |
| "Mr. Sato is a manager now" | The role changes after you approve |
| "Ms. Ito helps out until the end of March" | The role ends by itself after March 31. A role can also begin on a day, such as the first at work |
| "Mr. Sato has left" | All devices and keys of Mr. Sato stop at once. The history stays |
| "I lost my old phone" | That device stops. See [When a device is lost](pages.md#when-a-device-is-lost) |

## The first person

The owner exists as soon as the workspace is made. `obanto init` and `obanto deploy` print a link. Open it on your device and register. It works once, within 3 days. After that, `obanto invite owner --owner` in the folder of a workspace on this computer makes another, or open `/join` and enter the owner's key.

## Everyone after that

First [put it online](../README.md#on-cloudflare). On this computer only, the link opens nowhere else, and an AI working in the folder acts for the owner, whoever sits there.

- **A link registers one device, once, within 3 days.** It opens nothing else, and only the page of the person who approved shows it. The AI never sees it. Whoever opens it first becomes that person, so send it only to them. If it went to the wrong place, stop the person or the device.
- **The role decides everything**: what they see, what they may change, what they may approve. Somebody who does several things, or belongs to a group such as a committee, has several. Roles are in the blueprint. Ask "what can the front desk do?" before you invite.
- **Inviting always needs your device**, also while you answer in the conversation. An AI must not let anyone in, itself included.
- They then connect an AI of their own to `https://your-workspace.example/mcp` and confirm it is them. That AI can do what their role allows.
- **Someone who starts later can be invited now.** They register their device with the link, and it lets them in from the first day of their role.
- The workspace needs an owner. The last one cannot be stopped or given another role, or one that ends. A second owner is wise.

## People without an AI

Whoever registered a device can decide requests and get notices without an AI. Both are on one page, `/notify`: what waits for this person, and the notices for this device. Added to the home screen, it is one icon.

- They show with the device that it is them. After that they stay signed in there for 30 days, and for a while a press is enough to decide ([how long](blueprint.md#roles-who-may-do-what)).
- For work done over and over without an AI, such as counting stock or clocking in, have an app made outside. People sign in to it with the same device, and it does what their role allows. See [A page, chart or app for people](rest.md#a-page-chart-or-app-for-people).
- **One device, one account.** A tablet everybody uses is a member of its own, such as "Shop tablet", with a role that does what is done there. Invite it like a person and open the link on the tablet. The journal then says that the tablet did it. What must have a name, people do on their own phone.

## Someone who builds, but does not own

A person can have the role `banto`, the one of the AI that runs the workspace: "make Ms. Mori someone who may change how it works". They and their AI see all records and may change the blueprint. People, keys and wider rights still go to the owner, and so does whatever asks a person.

## Programs

A program gets a member of kind `agent` with a role of its own, and a key: "make a key for the till that may only add sales". The page shows the key once. See [Using a workspace from a program](rest.md).

For an AI: `invite` with `member`, `name` and `role` for someone new, `member` alone for one who is there, or `people` with up to 20 of these for one approval. `roles` in place of `role` gives several. `terms` says from when and until when a role holds. `save_member` changes roles or stops someone (`disabled`), `revoke_key` stops one device or key, `members` lists all.
