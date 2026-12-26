#!/usr/bin/env bash
# Tries a workspace's file store with a large file. Needs only curl, and no key: an AI makes the links.
#
#   bash try-files.sh send <link from upload_link> [megabytes]   sends a file, breaks off on the way, goes on, prints its id
#   bash try-files.sh view <link from file_link>                 reads from the middle, then all of it, and compares
set -euo pipefail
folder="${TMPDIR:-/tmp}/obanto-try-files"
file="$folder/film.bin"
fail() { echo "FAILED: $*" >&2; exit 1; }
sum() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }
number() { grep -oE "\"$1\": ?[0-9]+" | head -1 | grep -oE '[0-9]+$'; }

case "${1:-}" in
send)
  link="${2:?the link from upload_link}"
  [[ "$link" == https://*"#"* || "$link" == http://127.0.0.1:*"#"* ]] || fail "this is not a link from upload_link"
  workspace="$(echo "$link" | grep -oE '^https?://[^/#]+')"
  auth="Authorization: Bearer ${link##*#}"
  size=$(( ${3:-300} * 1024 * 1024 + 12345 ))
  mkdir -p "$folder"
  head -c "$size" /dev/urandom > "$file"
  mark="$(sum < "$file")"
  start() { curl -sS -X POST "$workspace/api/uploads" -H "$auth" -H 'Content-Type: application/json' -d "{\"name\":\"film.mp4\",\"type\":\"video/mp4\",\"size\":$size,\"mark\":\"${mark:0:16}\"}"; }
  answer="$(start)"
  id="$(echo "$answer" | grep -oE '"upload": ?"[^"]+"' | cut -d'"' -f4)" || fail "$answer"
  part="$(echo "$answer" | number partSize)"
  parts="$(echo "$answer" | number parts)"
  echo "$((size / 1024 / 1024)) MB in $parts parts"
  put() {
    dd if="$file" of="$folder/part" bs="$part" skip="$(($1 - 1))" count=1 2>/dev/null
    curl -sS -f -o /dev/null "${@:2}" -T "$folder/part" "$workspace/api/uploads/$id/$1" -H "$auth"
  }
  half=$(( parts / 2 ))
  for ((n = 1; n <= half; n++)); do put "$n"; done
  if put "$((half + 1))" --max-time 1 --limit-rate 1M 2>/dev/null; then echo "(this part was too quick to break off)"; else echo "broken off in part $((half + 1))"; fi
  answer="$(start)"
  have=" $(echo "$answer" | grep -oE '"have": ?\[[^]]*\]' | grep -oE '[0-9]+' | tr '\n' ' ')"
  echo "goes on, already there:$have"
  [[ "$answer" == *"$id"* ]] || fail "it did not go on with the same upload: $answer"
  for ((n = 1; n <= parts; n++)); do [[ "$have" == *" $n "* ]] || put "$n"; done
  answer="$(curl -sS -X POST "$workspace/api/uploads/$id" -H "$auth")"
  [[ "$answer" == *"$id"* && "$answer" != *'"error"'* ]] || fail "$answer"
  echo "OK: sent. The id of the file is $id"
  ;;
view)
  link="${2:?the link from file_link}"
  [[ -f "$file" ]] || fail "run send first"
  size=$(( $(wc -c < "$file") ))
  from=$(( size / 2 - 500000 ))
  status="$(curl -sS -o "$folder/piece" -w '%{http_code} in %{time_total}s' -r "$from-$((from + 999999))" "$link")"
  [[ "$status" == 206* ]] || fail "a piece from the middle answered $status"
  [[ "$(sum < "$folder/piece")" == "$(tail -c "+$((from + 1))" "$file" | head -c 1000000 | sum || true)" ]] || fail "the piece from the middle differs"
  echo "OK: 1 MB from the middle, $status"
  [[ "$(curl -sS -f "$link" | sum)" == "$(sum < "$file")" ]] || fail "the whole file differs"
  echo "OK: all $((size / 1024 / 1024)) MB came back unchanged"
  rm -f "$file" "$folder/piece" "$folder/part"
  ;;
*) sed -n '2,6p' "$0"; exit 2 ;;
esac
