#!/bin/sh
# Cargo runs this in place of rustc while scripts/md2html.ts builds the Markdown module; $1 is the real rustc.
# It passes everything through except `rustc -vV`, where it reports one fixed `host:` line. Cargo hashes that output
# into the metadata of the crate, which moves code in the module, so without this every kind of machine would build
# different bytes. Cargo still compiles for the real machine where it has to.
rustc="$1"
shift
if [ "$1" = "-vV" ] && [ "$#" -eq 1 ]; then
  out=$("$rustc" -vV) || exit $?
  printf '%s\n' "$out" | sed 's/^host: .*/host: x86_64-unknown-linux-gnu/'
  exit 0
fi
exec "$rustc" "$@"
