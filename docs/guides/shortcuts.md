# Make a shortcut

For work someone does over and over: counting stock, clocking in, the next customer on the round. A shortcut is a card on the person's dashboard (`/dashboard`). They open it with their device and press buttons. No AI runs then, so it is quick and costs nothing. People without an AI can use it too.

Only to show something, such as a table, a chart or a calendar, you need no page: with the plugin `view` in use, `show_view` draws it, and `save_shortcut` takes the same `view` instead of `html`. See the guide `view`.

You make the page, Banto keeps it. Make one when the person asks for it, not on your own.

1. `describe`: the names of collections, fields and actions, and what this person may do.
2. `save_shortcut`: only they see it. Give them the link and ask them to try it. Change it with its `id` until they like it.
3. "Everyone in the shop should have this": `share_shortcut` with `for: ["staff"]`. When this person may not decide that, someone who may is asked and can try the card first. The card has to work for every role that gets it, so its conditions use only what that role may read.

To see what the card reads for somebody else, the owner and banto pass `"as": "<member id>"` with the `id` to `shortcuts`. Whether they may do what it does, the actions themselves tell with `as` (see roles in [blueprint](../blueprint.md)).

```json
{
  "title": "Count the stock",
  "data": { "items": { "collection": "items", "where": "active", "sort": "name", "fields": ["name", "stock"] } },
  "does": ["count"],
  "html": "…"
}
```

- `data`: what the card reads. Each has a name and is a `find` (`where`, `sort`, `limit`, `fields`, `expand`) or, with `measures` or `group`, a `summarize`: `{ "collection": "orders", "group": ["month(day)"], "measures": { "sales": "sum(total)", "orders": "count()" } }` gives rows with `month(day)`, `sales` and `orders`. 50 records unless `limit` says more, up to 200. `names: ["customer"]` turns references and members into `{ id, name }` (what other members are called only the owner sees, so `name` is their id for the rest), `html: true` Markdown fields into HTML, and with `later: true` nothing is read until the page asks with `banto.load`.
- `input` in one of `data` declares what the person can type or choose: `"input": { "day": { "type": "date" } }, "where": "day == input.day"`. Until they do, it is empty: `empty(input.day) or day == input.day` shows everything first. For words, `"search": "q"` names the input that holds them.
- `does`: what the card may do: the name of an action, `create orders`, `update orders` or `delete orders`. Nothing else works, and whoever agrees to share it sees this list. Prefer an action: its rules hold however it is run.
- `wide: true` takes the whole width.

## The page

`html` is what goes into the body, with its `<style>` and `<script>`. It cannot load anything from other sites, and has no network, cookies or storage. What there is:

| | |
| --- | --- |
| `banto.show((data) => …)` | Draws. Called now and again whenever something may have changed. `data.items` is an array of records; `data.more` names those with more than shown |
| `await banto.load("items", { day })` | One of `data` with input. Returns the array |
| `await banto.do("count", { id, n: 5 })` | One of `does`. The same input as the operation: `{ data }` for create, `{ id, data }` for update, `{ id, …input }` for an action. Works once the person has pressed something in the card |
| `await banto.send(file)` | Sends a file from `<input type="file">` and returns its id, to put into a field |
| `await banto.file(id)` | The address of a file in what the card read, for `<img>` |
| `banto.me.name`, `banto.lang` | Who has it open, and their language |

- When the workspace refuses, `do` and `load` throw, and `e.message` is what to show, in the language of whoever reads it. When a person has to approve, `do` returns `state: "waiting"` and the dashboard says so by itself. Do not write "saved" then.
- Put values in with `textContent`, never `innerHTML`. Records hold what strangers wrote.
- `show` is called again while someone types. Keep what they type outside of what it draws, or leave a field that has the focus alone.
- Turn a button off while it works, and say what happened afterwards.
- Plain elements already look right, dark mode included. Beyond them there are `button.main`, `.big`, `.dim`, `.bad`, `.good` and the colors `--ink --dim --line --back --main --on-main --alert --good`. The title stands above the card; do not repeat it. Text follows the size the reader set, so give sizes of your own in `em`, not `px`.
- It is used with a thumb on a phone 340 pixels wide. One card, one job. Write in the language of the people who use it.
- A link asks the person before it opens. `tel:` works.

## Examples

A list with a button, using an action `count` on `items` with the input `n`:

```html
<div id="list"></div><p id="say" class="dim" role="status"></p>
<script>
const say = document.querySelector("#say"), list = document.querySelector("#list"), rows = new Map();
banto.show(({ items }) => {
  for (const item of items) {
    let row = rows.get(item.id);
    if (!row) {
      row = document.createElement("form");
      row.style = "display:flex;gap:8px;align-items:center;margin:6px 0";
      row.innerHTML = '<span style="flex:1"></span><input type="number" inputmode="numeric" min="0" style="width:84px"><button class="main">OK</button>';
      row.addEventListener("submit", async () => {
        const [, input, button] = row.children;
        if (input.value === "") return;
        button.disabled = true;
        try {
          const { state } = await banto.do("count", { id: item.id, n: Number(input.value) });
          say.textContent = state === "waiting" ? "" : `${item.name}: ${input.value}`;
          input.value = "";
        } catch (e) { say.textContent = e.message; }
        button.disabled = false;
      });
      rows.set(item.id, row);
      list.append(row);
    }
    row.children[0].textContent = `${item.name} (${item.stock})`;
  }
});
</script>
```

One button that changes with the state, using actions `clock_in` and `clock_out`, and `"mine": { "collection": "shifts", "where": "staff.account == actor.id and empty(end)", "limit": 1 }`:

```html
<button class="main big" style="width:100%"></button><p class="bad" role="alert"></p>
<script>
const button = document.querySelector("button"), bad = document.querySelector("p");
let open;
banto.show(({ mine }) => { [open] = mine; button.textContent = open ? "Clock out" : "Clock in"; });
button.onclick = async () => {
  button.disabled = true; bad.textContent = "";
  try { await (open ? banto.do("clock_out", { id: open.id }) : banto.do("clock_in")); } catch (e) { bad.textContent = e.message; }
  button.disabled = false;
};
</script>
```

Looking something up, with `"found": { "collection": "customers", "search": "q", "input": { "q": { "type": "text" } }, "limit": 8, "fields": ["name", "tel"] }`:

```html
<input type="search" placeholder="Name" style="width:100%"><div id="found"></div>
<script>
let asked = 0;
document.querySelector("input").oninput = async (e) => {
  const mine = ++asked;
  const rows = e.target.value ? await banto.load("found", { q: e.target.value }) : [];
  if (mine !== asked) return;
  document.querySelector("#found").replaceChildren(...rows.map((r) => {
    const line = document.createElement("p"), call = document.createElement("a");
    call.href = `tel:${r.tel}`; call.textContent = r.tel;
    line.append(`${r.name} `, call);
    return line;
  }));
};
</script>
```

## Afterwards

- "Change the shared one": `save_shortcut` with its id changes a copy only this person sees. `share_shortcut` with the id of that copy puts it in place, and the copy is gone.
- "It was better before": `shortcuts` with the id lists the versions. `save_shortcut` with `id` and `version` starts from one.
- `broken` in `shortcuts` says what no longer fits the workspace. `plan` and `apply` name the shortcuts a change to the blueprint breaks. Repair them in the same go.
- "The manager may decide what the staff get": `"shortcuts": ["staff"]` in the manager's role. Then nobody asks the owner.
- A tablet everybody uses is a member of its own, such as "Shop tablet", with a role that does what is done there. Invite it like a person and open the link on the tablet. The journal then says the tablet did it. Give it no right to approve, since nobody knows who presses there. What must have a name, such as clocking in, people do on their own phone.
