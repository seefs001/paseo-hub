#!/bin/sh
set -eu

snapshot_file="$(mktemp)"
trap 'rm -f "$snapshot_file"' EXIT

cp src/routeTree.gen.ts "$snapshot_file"
npm run build:start >/dev/null
diff -u "$snapshot_file" src/routeTree.gen.ts
