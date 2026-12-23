# Files

Pictures, films, drawings, contracts: a workspace keeps files of any size next to its records.

## Sending

| From | How |
|---|---|
| An AI | `upload` for something small that it has at hand |
| A person | The AI makes a page with `upload_link`. They open it on their phone or computer and choose files. It works for 24 hours and opens nothing else |
| A computer | `banto upload film.mp4`, or with such a link: `banto upload film.mp4 --link <url>` |
| A form on a website | `<input type="file">` whose name is a field of type `file` |

Banto has no size limit of its own. Files over 16 MB go in parts. When the connection breaks, sending the same file again sends only what is missing.

Members may send files if their role has `"upload": true`, or `"upload": "50mb"` to set the largest one. Visitors (`public`) can send 20 MB unless the role says otherwise, and files of theirs that nothing uses stop at 1 GB in total.

### Over HTTP

One request carries up to 90 MB:

```sh
curl -X POST "$WORKSPACE/api/files?name=a.png" -H "Authorization: Bearer $KEY" -H "Content-Type: image/png" --data-binary @a.png
```

For anything larger:

1. `POST /api/uploads` with `{ "name", "type", "size", "mark" }`. The answer has `upload` (this will be the id of the file), `partSize`, `parts` and `have`, the parts that already arrived. `mark` is anything that tells one version of the file from another, such as when it was last changed. The same call later goes on with the same upload.
2. `PUT /api/uploads/<upload>/<n>` with part `n`, counted from 1. All parts have `partSize` bytes, only the last may be smaller. Any order works, also several at once.
3. `POST /api/uploads/<upload>` when all are there.

`GET /api/uploads/<upload>` shows how far it is and `DELETE` stops it. An upload left alone is cleared after 6 days.

## Reading

- `/files/<id>` is one file. It never changes.
- `/files/<collection>/<record>/<field>` is whatever that field holds now. Replace the file in the record and the address stays the same. `undo` brings the old one back.

Both answer `Range`, so players can jump to the middle of a film.

Who may read a record's field may open its file. A picture in published text is public, and not public once the text is not. `file_link` makes a link that works without a key for 15 minutes, 4 hours for video and sound.

## Clearing up

There is no trash to empty. As soon as nothing uses a file, its time starts:

- A file that was in use stays for **90 days**, so that undo and earlier versions keep working. Using it again stops the time.
- A file that nothing ever used goes after 7 days.

"Uses" means a field, a text that mentions it, a page of the website, or a request still waiting for an answer. Change the time with `"keepFiles": "30d"` at the top of the blueprint or on one collection; `"forever"` keeps everything. If several collections used a file, the longest time counts. Making it shorter asks a person.

`files` shows what is stored, how much space it takes, and when each unused file goes.

**Sent by mistake?** `delete_file` removes one file at once, also from every earlier version. If it was never used, the one who sent it can do this without a question. Otherwise a person confirms, and sees which records will lose it. The journal keeps that a file was deleted, not its name. `purge` does the same with all files a record ever had, except those that something else uses.

What this cannot reach:

- copies that people have saved, and exports made before
- caches of public files, for up to a minute
- on Cloudflare, the workspace's database can be [restored to any point in the past 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). That has records and names, not the content of files

## Where files are

In a folder (`.banto/files`) on your own computer, in R2 on Cloudflare. Any store with an S3 API can take their place: Backblaze B2, Amazon S3, Wasabi, MinIO and others. Who may see what, links and undo work the same, because every file still goes through the workspace. Keep the bucket private.

Set `BANTO_FILES` on the server. It is a secret, so it does not go into the blueprint and no AI can read it.

```sh
npx wrangler secret put BANTO_FILES     # on Cloudflare: paste the JSON when it asks
```

```json
{ "endpoint": "https://s3.us-west-004.backblazeb2.com", "bucket": "my-workspace", "keyId": "…", "key": "…" }
```

On Node, set an environment variable with the same JSON. `region` is taken from the endpoint and can be given. `prefix` puts everything in one folder of the bucket. With Backblaze B2, make an application key for that one bucket which can read, write and delete.

Before the first file goes there, Banto writes, reads and deletes a small one of its own, whole and in parts. Until that works, files stay where they were going, and the workspace is open all along. `https://your-workspace.example/health` and `files` say what is wrong. For Backblaze B2, note that the master key does not work: make an application key for the one bucket, with read and write.

To try it with a large file, `scripts/try-files.sh` sends 300 MB, breaks off on the way, goes on, and reads it back. It needs only curl and the links an AI makes with `upload_link` and `file_link`.

**Moving.** Once `BANTO_FILES` is set, files kept so far move there by themselves, a little at a time, and are served from where they are until then. `files` shows how much is left. To move from one such store to another, set the old one as `BANTO_FILES_FROM`. To come back, remove `BANTO_FILES` and set it as `BANTO_FILES_FROM`. When nothing is left, remove `BANTO_FILES_FROM`.

Banto only ever deletes objects it put there itself.
