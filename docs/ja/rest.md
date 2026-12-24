# プログラムからワークスペースを使う

どの操作も `POST /api/<名前>` で、JSON を送り、JSON が返る。設計図に書いた操作も同じで、`book` なら `POST /api/book` になる。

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

- **何があるか。** `GET /api/openapi` が、送った鍵から見えるこのワークスペースを OpenAPI 3.1 で返す。その鍵が使えるコレクション、項目、操作だけが載る。ここからクライアントや型を作れる。設計図が変われば、これも変わる。短い説明は `GET /api/describe`。
- **鍵。** ワークスペースの AI に、専用の役割を持つ `agent` のメンバーと、その鍵を頼む。持ち主が承認し、鍵は一度だけ表示される。鍵はサーバーに置き、ページには書かない。`public` の役割でできることは、鍵なしで、どのサイトからでも使える。
- **読む。** `find` は `where` `search` `sort` `limit` `fields` `expand` `html` を取る。`fields` に `["name", "total"]` のように書くと、その項目だけが返る。次のページは、同じ内容に `cursor`（前の答えの `next`）を足して送る。`next` が `null` なら終わり。`get` は `id` を 1 つ取る。`free_time` は、まだ予約できる時間を答える。`summarize` は数えて合計する。`expand` を使うと、参照が id ではなくレコードで返る。読むだけなら GET でもよい: `/api/find?collection=news&limit=10`。
- **書く。** `create` は `data`、または 500 件までの `records`。`update` は `id` と `data`、または `{ id, data }` を並べた `records`。1 回の呼び出しは、全部成功するか、何も起きないかのどちらか。`"preview": true` なら、変えずに結果だけを見せる。合計などの計算項目がどう変わるかは `computed` に入る。
- **送り直す。** 返事が来なかったら、同じ `requestId` で同じ内容を送る。二重には実行されない。付けずに送っていたときは、2 回目の答えに `alike` が付き、10 分以内にあった 1 回目の `change` が分かる。同じ売上が 2 つあるのは普通なので、どちらも保存する。間違いなら、片方を取り消す。
- **同時に書く。** 読んだときの `version` を送る。その後に、同じ項目を誰かが変えていれば `conflict` になり、`details` に、誰が、いつ、何に変えたかが出る。ほかの項目だけなら保存され、`meanwhile` にその変更が並ぶ。`delete` と操作では、どの変更でも `conflict` になる。
- **CSV。** ファイルを送り、その id で `import_csv` を呼びます。終われば答えが返ります。20 秒を超えると `state: "running"` が返るので、その `change` と `wait: 45` で `changes` を呼びます。保存されたのは `done` のときだけです。`export_csv` は、ファイルが流れてくる `url` を返します。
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

## 変化を知らせてもらう

設計図の hook は、何かが起きた後に POST を送る（[設計図の書き方](blueprint.md)の hooks）。ワークスペースから来たものかは `Banto-Signature: t=<時刻>,v1=<署名>` で確かめる。署名は、`<時刻>.<本文>` を HMAC-SHA256 にした 16 進の値。秘密は `banto hook_secret <hook の名前> --owner` で表示される。時刻（秒）が 5 分より古いものは断る。同じ知らせが 2 度届くことがあるので、`Banto-Message` を覚えておく。
