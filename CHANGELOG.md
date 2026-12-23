# Changes

[日本語](docs/ja/changelog.md)

`banto upgrade` shows what is new here and brings Banto up to date.

## 0.3.0

2026-12-23

- Markdown is turned into HTML by the converter of femtocms, written in Rust. It follows the CommonMark rules, keeps the alignment of tables, handles bold next to Japanese brackets, and is faster on long texts.
- A bare URL ends where Japanese text goes on, instead of swallowing it.

## 0.2.2

2026-12-23

- Check lists in Markdown (`- [ ]` and `- [x]`) show as boxes.
- What Markdown can do is written down in [Writing a blueprint](docs/blueprint.md).

## 0.2.1

2026-12-23

- `banto upgrade` finds new versions in any copy made with `git clone`. In a copy of 0.2.0, run `git pull` once instead.

## 0.2.0

2026-12-23

- **Upgrading is one command.** `banto upgrade` tries the new version on a copy first, then changes over. A workspace on Cloudflare is deployed again and checked, and goes back by itself if the new version does not answer. Data, keys and devices stay.
- An AI that works from the command line mentions a new version when there is one. It never upgrades unless you say so.
- In the folder of a workspace that you put online, commands now use the one online. Before, they went on using the copy that stayed on the computer. `--here` still reaches that one.
- An installation is now called a workspace. Existing folders, logins and data stay as they are.

## 0.1.0

2026-12-23

The first version: one blueprint, confirmations, undo, files of any size, several AIs at once, the website plugin, `banto deploy`, `banto login`, and moving in from femtocms.
