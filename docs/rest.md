# Using a workspace from a program

Every operation is `POST /api/<name>` with JSON in and JSON out. The actions of the blueprint are operations too: an action `book` is `POST /api/book`.

```sh
curl -X POST "$WORKSPACE/api/find" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "news", "where": "category == '\''event'\''", "sort": "-publishedAt", "limit": 10 }'
```

```js
const banto = async (name, input = {}) => {
  const response = await fetch(`${WORKSPACE}/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}) },
    body: JSON.stringify(input),
  });
  const body = await response.json();
  if (body.error) throw Object.assign(new Error(body.error.message), body.error);
  return body;
};
const { records, next } = await banto("find", { collection: "news" });
```

- **What there is.** `GET /api/openapi` describes this workspace for the key you send, in OpenAPI 3.1: only the collections, fields and actions that key may use. Make a client or types from it. It changes with the blueprint. `GET /api/describe` says the same in short.
- **Keys.** Ask the AI of the workspace for a member of kind `agent` with a role of its own, and a key for it. The owner approves and sees the key once. Keep it on a server, never in a page. What the role `public` may do needs no key and works from any website.
- **Reading.** `find` takes `where` `search` `sort` `limit` `fields` `expand` `html`. `fields` keeps the answer to the ones you name, such as `["name", "total"]`. For the next page send the same with `cursor` set to `next`, until it is `null`. `get` takes one `id`, or `field` and `value` for a `unique` text field, such as the slug in an address. `free_time` says when something can still be booked. `summarize` counts and adds up. With `expand`, a reference comes back as a record instead of an id. Reading also works with GET: `/api/find?collection=news&limit=10`.
- **Writing.** `create` takes `data`, or up to 500 `records`. `update` takes `id` and `data`, or `records` of `{ id, data }`. A call happens completely or not at all. `"preview": true` shows the outcome without changing anything, and in `computed` what it does to totals and other computed fields.
- **Sending again.** After a timeout, send the same call with the same `requestId`. It never runs twice. If you sent it without one, the answer to the second has `alike`, with the `change` of the first from the last 10 minutes. Both are saved, since two equal sales are normal. Take one back if it was a mistake.
- **Two writers.** Send the `version` you read. If someone changed a field you write since, you get `conflict`, and `details` says who, when and to what. If they changed only others, yours is saved and `meanwhile` lists theirs. For `delete` and actions any change is a `conflict`.
- **CSV.** Send the file, then `import_csv` with its id. It answers when it is done, or after 20 seconds with `state: "running"`: then ask `changes` with its `change` and `wait: 45`. Only `done` means that something was saved. `export_csv` returns a `url` that streams the file.
- **Files.** See [Files](files.md#over-http). `/files/<collection>/<id>/<field>` always gives the current file.

## Answers

| Status | `error.code` | What to do |
|---|---|---|
| 200 | | Done |
| 202 | | `state: "waiting"`: a person decides at `url` first. Do not send it again. `changes` with its `change` and `wait: 45` answers as soon as they decide. With `yourPersonCanDecide: false`, somebody other than the person you work for decides |
| 422 | `invalid` | The input is wrong. `details` names each field |
| 401, 403 | `unauthorized`, `forbidden` | The key or its role does not allow it |
| 404 | `not_found` | Not there, or not for you |
| 409 | `refused` | A rule of the workspace says no. Trying again does not help. Show `message` to the person |
| 409 | `conflict` | It changed after you read it |
| 429 | `too_many` | `hint` says in how many seconds to try again |
| 500 and others | `internal` | Try again with the same `requestId`, waiting longer each time |

`message` is a sentence for people, `hint` is for whoever wrote the program.

## Sign-in for your own app

Your app can leave its sign-in to the workspace. Ask the AI of the workspace to add it to [`apps`](blueprint.md#apps-signing-in-to-apps-made-elsewhere); the owner approves it once.

It is OpenID Connect, so a library for that does the work. Give it the address of the workspace as the issuer (it reads `/.well-known/openid-configuration`), the name in `apps` as the client id, no client secret, and PKCE with `S256`. By hand it is three steps:

1. Send the browser to `/oauth/authorize` with `client_id` `redirect_uri` `response_type=code` `scope=openid profile` `state` `code_challenge` `code_challenge_method=S256`.
2. The person confirms with their device and comes back to `redirect_uri` with `code` and `state`. Check `state`. A refusal comes back as `error`.
3. Your server POSTs `grant_type=authorization_code` `code` `client_id` `redirect_uri` `code_verifier` to `/oauth/token`, as a form. The answer has `access_token`, `expires_in` and an `id_token` signed with RS256.

`GET /oauth/userinfo` with the token gives `sub` (the id of the member) `name` `role` `role_name`. With `work: true` the same token works at `/api/…` above, as the person.

- **Keep the token on your server**, or encrypted in an `HttpOnly` cookie. No script of a page should see it.
- **A 401 means the sign-in is over**, because time ran out, the person was stopped or the app was taken out. Send them to sign in again. An app without `work` only notices when it asks `/oauth/userinfo`.
- **Signing out:** POST `token` to `/oauth/revoke`.
- **On Cloudflare**, a Worker cannot fetch another Worker of the same account by its workers.dev address (error 1042). Give your app a service binding to the workspace, and call that in steps 3 and later.
- There is no email address, no client secret and no sign-in unseen (`prompt=none` answers `login_required`). A product that insists on one of these cannot use it.

## Hearing about changes

A hook in the blueprint sends a POST after something happened (see [hooks](blueprint.md#hooks-telling-the-outside)). Check that it is from the workspace: `Banto-Signature: t=<time>,v1=<sign>`, where `sign` is the HMAC-SHA256 in hex of `<time>.<body>`. The secret for it is what `banto hook_secret <hook> --owner` shows. Refuse a `<time>` in seconds that is more than five minutes old. The same message can come twice, so remember `Banto-Message`.
