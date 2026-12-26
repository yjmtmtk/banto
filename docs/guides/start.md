# Set up a workspace by talking

For: someone wants to keep track of something, and the workspace is empty or lacks it.

1. **Ask little.** What do they keep track of, who works with it, and what must never happen (overbooking, selling more than there is, paying without approval)? Three questions at most. If they have a list, a file or a photo of a paper form, start from that.
2. **Read** `blueprint` with `guide: true` (`obanto blueprint --guide`), and look at the current one. If it came from a preset, look at its `jobs` too: they act by themselves.
3. **Draft** the collections, in the words the person uses, as labels in their language. Prefer few. Whatever can be computed is a `rollup` or `formula`: never a number someone must remember to change. What must never happen becomes a `rule`, `unique` or `noOverlap`, not an instruction. A limit found in their data or on their form ("max. 12", "until 5 pm") is such a rule too: ask in one line whether it holds, then write it.
4. **Actions** are what people say they do: "book", "ship", "send back". Make one when several records change together, or when a field may only change in one way (make it `locked`). What was sent out, such as an invoice or a confirmed order, no longer changes: a `locked` state, and a rule or an action for correcting it with a new record.
5. **Roles** last: only for people or programs who are really there. `ask` only where the person said they want to decide.
6. `plan`, then `apply`. Until the first record or device is there, any change goes through without asking, so reshape freely now. Try the rules that must never break with `preview: true`, which leaves no trace: `create` with several `records` at once shows what happens when it fills up. Try each role as well, with `as` and the id of a member or `public`: one thing they must be able to do, and one they must not. If the person is there, make two or three real records with them. If not, leave the workspace empty.
7. **Say it back** in a few sentences: what is kept, what the workspace refuses, what you will ask about. Not the blueprint itself.

Then stop. No list of what else could be added.

Later wishes are small patches: read the blueprint again, send only what changes. A mistake goes back with `apply` and `revision`.

**When a person must answer** (a request, or a sign-in), show the link and wait yourself: `changes` with `change` and `wait: 45`, or `obanto wait <id>`. It returns when they decide. Do not ask them to report back. Then go on with what they first asked for. With `yourPersonCanDecide: false` somebody else decides: say who, and do not wait.
