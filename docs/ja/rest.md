# プログラムからワークスペースを使う

どの操作も `POST /api/<名前>` で、JSON を送り、JSON が返る。設計図に書いた操作も同じで、`book` なら `POST /api/book` になる。

```sh
curl -X POST "$WORKSPACE/api/find" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "news", "where": "category == '\''event'\''", "sort": "-publishedAt", "limit": 10 }'
```

```js
const obanto = async (name, input = {}) => {
  const response = await fetch(`${WORKSPACE}/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}) },
    body: JSON.stringify(input),
  });
  const body = await response.json();
  if (body.error) throw Object.assign(new Error(body.error.message), body.error);
  return body;
};
const { records, next } = await obanto("find", { collection: "news" });
```

- **何があるか。** `GET /api/openapi` が、送った鍵から見えるこのワークスペースを OpenAPI 3.1 で返す。その鍵が使えるコレクション、項目、操作だけが載る。ここからクライアントや型を作れる。設計図が変われば、これも変わる。短い説明は `GET /api/describe`。
- **鍵。** ワークスペースの AI に、専用の役割を持つ `agent` のメンバーと、その鍵を頼む。持ち主が承認し、鍵は一度だけ表示される。鍵はサーバーに置き、ページには書かない。`public` の役割でできることは、鍵なしで、どのサイトからでも使える。
- **読む。** `find` は `where` `search` `sort` `limit` `fields` `expand` `html` を取る。`fields` に `["name", "total"]` のように書くと、その項目だけが返る。次のページは、同じ内容に `cursor`（前の答えの `next`）を足して送る。`next` が `null` なら終わり。`get` は `id` を 1 つ取る。`unique` の文字の項目なら、アドレスの slug のように `field` と `value` でもよい。`free_time` は、まだ予約できる時間を答える。`summarize` は数えて合計する。`expand` を使うと、参照が id ではなくレコードで返る。読むだけなら GET でもよい: `/api/find?collection=news&limit=10`。
- **書く。** `create` は `data`、または 500 件までの `records`。`update` は `id` と `data`、または `{ id, data }` を並べた `records`。1 回の呼び出しは、全部成功するか、何も起きないかのどちらか。`"preview": true` なら、変えずに結果だけを見せる。合計などの計算項目がどう変わるかは `computed` に入る。
- **送り直す。** 返事が来なかったら、同じ `requestId` で同じ内容を送る。二重には実行されない。付けずに送っていたときは、2 回目の答えに `alike` が付き、10 分以内にあった 1 回目の `change` が分かる。同じ売上が 2 つあるのは普通なので、どちらも保存する。間違いなら、片方を取り消す。
- **同時に書く。** 読んだときの `version` を送る。その後に、同じ項目を誰かが変えていれば `conflict` になり、`details` に、誰が、いつ、何に変えたかが出る。ほかの項目だけなら保存され、`meanwhile` にその変更が並ぶ。`delete` と操作では、どの変更でも `conflict` になる。
- **CSV。** ファイルを送り、その id で `import_csv` を呼びます。終われば答えが返ります。20 秒を超えると `state: "running"` が返るので、その `change` と `wait: 45` で `changes` を呼びます。保存されたのは `done` のときだけです。`export_csv` は、ファイルが流れてくる `url` を返します。
- **試す。** ワークスペースに[お試し用の複製](blueprint.md#先に試すとき-お試し用の複製)がある間は、同じ鍵で、同じ呼び出しを `/trial/api/<操作>` に POST で送ると、複製の中で動く。答えに `inTrial: true` が付く。
- **ファイル。** [ファイル](files.md)を見る。`/files/<コレクション>/<id>/<項目>` は、いつもいまのファイルを返す。

## 返事

| 状態 | `error.code` | どうするか |
|---|---|---|
| 200 | | 済んだ |
| 202 | | `state: "waiting"`: 人が `url` で決めるまで待つ。送り直さない。`changes` に、その `change` と `wait: 45` を渡すと、決まりしだい結果が返る。`yourPersonCanDecide: false` なら、決めるのは、いま頼んでいる人とは別の人 |
| 422 | `invalid` | 入力が違う。`details` に項目ごとの理由がある |
| 401, 403 | `unauthorized`, `forbidden` | 鍵か、その役割では許されていない |
| 404 | `not_found` | ないか、見せられない |
| 409 | `refused` | ワークスペースの決まりで断られた。送り直しても同じ。`message` を人に見せる |
| 409 | `conflict` | 読んだ後に変わった |
| 429 | `too_many` | 何秒後に送り直すかが `hint` にある |
| 500 など | `internal` | 同じ `requestId` で、間を空けながら送り直す |

`message` は人に見せる文、`hint` はプログラムを書く人のための文。

## サイトを作る

内容を持ち、訪問者に見せるものを決めるのがワークスペース。サイトは、合う道具で外に作って出す。`public` の役割でできることは、鍵なしで、どのサイトからでも使えるので、つなぐための準備はいらない。

- **サーバーで、組み立てのときに、またはページの中で。** どれでも呼び方は同じ。検索に載せたいページは、サーバーで HTML にする。ページの中で読むときは、読めなかったことを、空の一覧と区別して見せる。
- **アドレスには、`unique` の文字の項目を使う。** `slug` など。`/api/get?collection=news&field=slug&value=opening` で、その記録が返る。`moved: true` が付いていれば、前のアドレスで来ている。答えの `slug` のアドレスへ 301 で送ると、外からのリンクが切れない。`public` が読めるコレクションで使える。404 は、ページがないか、訪問者には見せないもの。
- **値は文字。Markdown だけが別。** `html: true` を付けると、そのまま使える安全な HTML になっている項目の名前が `html` に並ぶ。ほかの値は、必ずエスケープする。選択肢の言葉は `labels`、時間帯は `zone` に入る。ファイルはワークスペースの `/files/<id>` にあるので、前にワークスペースのアドレスを付ける。Markdown の HTML の中も同じ。
- **`where` に入れる値** は引用符で囲む。中の引用符は `\'`、`\` は `\\` と書く。`contains()` は大文字と小文字を区別しない。
- **新しさ。** 鍵のない GET の答えは、15 秒まで使い回してよい。変更は、すぐ後に出る。混むページでは手前で長めに持つか、[フック](#変化を知らせてもらう)が来たら作り直す。
- **フォーム。** ページから直接 `POST /api/create` か操作を呼ぶ。断るときの言葉は、ブラウザが送る `Accept-Language` の言語になる。`message` を見せ、`details` は各項目の横に出す。公開する前に、`"as": "public"` で訪問者に見えるものを確かめる。
- **公開前に見る。** `preview_link` のアドレスに `/api/<名前>` を続けて POST すると、準備した変更が済んだものとして答える。

### フォームを守る

`public` に作らせたものは、だれでも、どこからでも送れる。上限は、1 つの送信元につき 1 分 30 回。送信元は、呼び出しが来た場所のこと。サイトのサーバーがまとめて送ると、全員で 30 回になる。たいていの問い合わせフォームは、これで足りる。フォームを作ったら、ボット対策を足せることを一言だけ伝える。望まれなければ、それ以上は勧めない。

ボット対策（Cloudflare Turnstile や hCaptcha など）を付けるときや、決まった場所からの送信だけを受けたいときは、サイト側の小さなサーバー（Worker など）を間に挟む。

1. その記録を作ることだけができる役割を用意する。書ける項目も、フォームにあるものだけにする: `"contact_form": { "can": { "inquiries": { "create": { "fields": ["name", "text"] } } }, "limit": "30/minute" }`。訪問者全員が 1 つの鍵で届くので、この上限は全員の合計になる。
2. その役割のメンバーを `"kind": "agent"` で作り、鍵を出す（`issue_key`）。人が認めると、鍵は 1 度だけ見える。それを本人が、サーバーの秘密の値として登録する。ページには書かない。
3. **`public` からは、その記録を作る権限を外す。** 残っていると、サーバーを通らずに送れるので、確認の意味がなくなる。ページに部品を貼っただけで、サーバーが確かめていないときも同じ。
4. フォームの送り先をそのサーバーにする。サーバーは、トークンが本物かをサービスに問い合わせ、本物のときだけ、鍵を付けて `POST /api/create` を呼ぶ。

## 人に見せるページ、グラフ、アプリ

記録を好きな形で見たいと言われたら、いちばん良いと思う道具で、外に作ります。

- **デザインと情報を、必ず切り離します。** デザインは `find` や `summarize` の答えをそのまま受け取り、記録にある数字、名前、日付を、デザインの中に書き込みません。人は続けて「去年の分で同じものを」「もう 1 つの店でも」と言うからです。そのとき変わるのは問い合わせだけで、見た目はそのまま使えます。
- **開いた人に、いまの内容を。** 何人もが使うもの、毎日使うものは、[ここでサインインする](#自分のアプリのサインイン)アプリにして、開くたびに尋ねます。見えるのは、それぞれの役割で見てよいものだけです。1 度見るだけなら、デザインと情報を別々の部分にして渡します。
- **値は文字として入れます。HTML としては入れません。** 記録には、知らない人が書いた言葉も入るからです。

決まりではなく、こんな使い方もできるという提案です。気に入ったデザインは、`templates` のようなふつうのコレクションに置けます。デザインと、どんなときに使うかと、中身を取る問い合わせを一緒に入れておきます。すると「これをテンプレートに置いといて」「売上のと同じ見た目で」が、誰の AI でも通じます。このコレクションは、頼まれたときに作ります。

## 自分のアプリのサインイン

自分で作ったアプリの入口を、ワークスペースの認証に任せられる。ワークスペースの AI に、[`apps`](blueprint.md#apps-外で作ったアプリにサインインする) へ足すように頼む。持ち主が一度だけ承認する。

形は OpenID Connect なので、対応するライブラリがそのまま使える。発行元（issuer）にワークスペースの住所（`/.well-known/openid-configuration` を読む）、client id に `apps` で付けた名前を渡す。client secret はなし、PKCE は `S256`。自分で書くなら、3 段階になる。

1. ブラウザーを `/oauth/authorize` へ送る。`client_id` `redirect_uri` `response_type=code` `scope=openid profile` `state` `code_challenge` `code_challenge_method=S256` を付ける。
2. 本人が端末で確かめると、`code` と `state` を付けて `redirect_uri` に戻る。`state` を確かめる。断ったときは `error` が付く。
3. サーバーから `/oauth/token` へ、`grant_type=authorization_code` `code` `client_id` `redirect_uri` `code_verifier` をフォームの形で POST する。`access_token`、`expires_in`、RS256 で署名した `id_token` が返る。

その鍵で `GET /oauth/userinfo` を呼ぶと、`sub`（メンバーの id）`name` `role` `role_name` `roles`（全部の役割。おもなものが先頭）が返る。`work: true` なら、同じ鍵で上の `/api/…` を本人として使える。

- **鍵はサーバーに置く。** または、暗号にして `HttpOnly` の Cookie に入れる。ページのスクリプトに見せない。
- **401 は、サインインが終わったしるし。** 時間が過ぎた、本人が止められた、アプリが外された、のどれか。もう一度サインインしてもらう。`work` のないアプリは、`/oauth/userinfo` に聞いたときに初めて気づく。
- **サインアウト**は、`/oauth/revoke` に `token` を POST する。
- **Cloudflare では**、同じアカウントの別の Worker を workers.dev の住所で呼べない（エラー 1042）。アプリにワークスペースへのサービス バインディングを付け、3 から先はそれで呼ぶ。
- メールアドレス、client secret、画面を出さないサインイン（`prompt=none` には `login_required` を返す）はない。どれかを必ず求める製品では使えない。

## 変化を知らせてもらう

設計図の hook は、何かが起きた後に POST を送る（[設計図の書き方](blueprint.md)の hooks）。ワークスペースから来たものかは `Obanto-Signature: t=<時刻>,v1=<署名>` で確かめる。署名は、`<時刻>.<本文>` を HMAC-SHA256 にした 16 進の値。秘密は `obanto hook_secret <hook の名前> --owner` で表示される。時刻（秒）が 5 分より古いものは断る。同じ知らせが 2 度届くことがあるので、`Obanto-Message` を覚えておく。
