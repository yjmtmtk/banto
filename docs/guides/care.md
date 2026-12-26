# Look after a workspace

For: "is everything all right?". Only when they ask.

1. `catch_up`: what others changed, and open notes. Tell the person only what matters to them.
2. `describe`: `attention` lists settings that may not do what people think.
3. `changes`: what is open. `waiting` is for a person, `planned` for its time, `prepared` was never released or failed at its time (`failed` says why). What nobody wants any more: `withdraw`. A request of somebody else the person declines.
4. `messages`: jobs that did not go through, what could not be sent to other services, and notices from them that failed. Usually an address or a secret changed. Once the cause is gone, `retry` with the id.
5. `files` with `unused: true`: how much space goes by itself, and when. `problem` means the store does not work.
6. `members`: keys and people nobody uses any more. Say which; the person decides.

**When something went wrong.** Find it with `changes` and `state: "done"`, by collection, record or person. `undo` takes a whole change back, also one of many records, and leaves what others changed beside it. If someone changed the same fields later, it refuses, and `details` says who and to what: `leaveChanged: true` takes back the other records. `history` shows each version of a record and `restore` brings one back. Say what you will undo before you undo the work of someone else.

**When it is slow.** A `where` on a field that is not a reference, `select` or `sort` reads everything. Sort by the usual order, page with `limit`, count with `summarize`, and search with `search`.

**A secret ballot.** What one action writes stands together in the journal. So whoever runs the workspace can see which vote came with which ticket, even when no field connects them. Say so before people rely on it.

**Personal data someone wants gone.** `delete` and then `purge`: the content leaves the journal too. A person confirms, and sees whose record it is. For several that belong together, such as a customer and their orders, give `purge` all of them in `records`: one approval. Two places keep a copy for a while: files made by `obanto export`, and on Cloudflare the point in time history, which goes back 30 days. Say so if they need it gone everywhere. If such data has to go after some time as a matter of course, propose `erase` on the collection: then nobody has to remember it.

**Bringing Obanto itself up to date.** On the computer it was set up on, an AI runs `obanto upgrade` in the folder of the workspace. From here it cannot be done; say so when they ask for it, with the sentence to give that AI: "Bring Obanto up to date".
