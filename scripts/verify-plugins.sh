#!/usr/bin/env bash
# Plugin loading verify: a pipeline's `plugins:` key loads engines from a package.
# Proves: validate, extract and load run examples/plugin-fixture.yml through
# @portara-io/plugin-fixture; connectors list shows built-ins only unless a plugin is
# asked for; plugins list --check loads every installed plugin; a missing package and
# a plugin that reuses a built-in id both exit 3 with their fix; transform ignores
# `plugins:` and runs although the named package is not installed.
# Run from anywhere; needs pnpm. No Docker, no network.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
EXAMPLE="$ROOT/examples/plugin-fixture.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# The fixture engines are a plugin: pipelines here resolve @portara-io/plugin-fixture from this link.
ln -s "$ROOT/node_modules" "$WORK/node_modules"
fail() { echo "   $*"; exit 1; }

echo "0. build"
pnpm build >/dev/null

echo "1. validate, extract and load the example through the fixture plugin"
$BIN validate "$EXAMPLE" --json > "$WORK/validate.json" || fail "validate exited $?"
node -e '
const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const p=(r.plugins||[]).find(p=>p.name==="@portara-io/plugin-fixture");
if(!r.ok||!p||!p.sources.includes("fixture")||!p.destinations.includes("memory")){console.error("   "+JSON.stringify(r));process.exit(1)}' \
  "$WORK/validate.json" || fail "validate did not report the fixture plugin"
echo "   validate: ok, plugins: @portara-io/plugin-fixture (fixture, memory)"
$BIN extract "$EXAMPLE" --out "$WORK/rows.ndjson" --work-dir "$WORK/.portara" --json > /dev/null \
  || fail "extract exited $?"
node -e '
const n=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").length;
if(n!==3) process.exit(1)' "$WORK/rows.ndjson" || fail "extract did not write 3 rows"
echo "   extract: 3 rows"
$BIN load "$EXAMPLE" --in "$WORK/rows.ndjson" --work-dir "$WORK/.portara" --json > "$WORK/load.json" \
  || fail "load exited $?"
node -e '
const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
if(!r.ok||r.target.type!=="memory"||r.rows.written!==3){console.error("   "+JSON.stringify(r));process.exit(1)}' \
  "$WORK/load.json" || fail "load did not write 3 rows to memory"
echo "   load: 3 rows written to memory"

echo "2. connectors list: built-ins only by default, the fixture engines with --plugin and --all-plugins"
cd "$WORK"
$BIN connectors list --json > builtin.json
$BIN connectors list --plugin @portara-io/plugin-fixture --json > named.json
$BIN connectors list --all-plugins --json > all.json
node -e '
const fs=require("fs");
const FX="@portara-io/plugin-fixture";
const list=f=>JSON.parse(fs.readFileSync(f,"utf8"));
const tag=m=>m.kind+":"+m.id;
const b=list("builtin.json"), n=list("named.json"), a=list("all.json");
const bad=[];
if(b.length===0) bad.push("the default list is empty");
if(b.some(m=>m.origin!=="builtin")) bad.push("a non-builtin origin without a plugin");
// What the plugin adds is read from the list itself, so a new fixture engine needs no change here.
const fx=n.filter(m=>m.origin===FX);
if(!fx.some(m=>tag(m)==="source:fixture")||!fx.some(m=>tag(m)==="destination:memory")) bad.push("--plugin does not list fixture and memory from "+FX);
for(const m of fx) if(b.some(x=>tag(x)===tag(m))) bad.push("plugin engine "+tag(m)+" listed without a plugin");
// --plugin adds to the default list: nothing removed, nothing replaced, nothing else added.
const rest=n.filter(m=>m.origin!==FX);
if(JSON.stringify(rest.map(tag))!==JSON.stringify(b.map(tag))||rest.some(m=>m.origin!=="builtin")) bad.push("--plugin changed the built-in part of the list");
// --all-plugins holds every built-in and every fixture engine, each with its origin.
for(const m of b) if(!a.some(x=>tag(x)===tag(m)&&x.origin==="builtin")) bad.push("--all-plugins lost built-in "+tag(m));
for(const m of fx) if(!a.some(x=>tag(x)===tag(m)&&x.origin===FX)) bad.push("--all-plugins does not list "+tag(m)+" from "+FX);
if(bad.length){console.error("   "+bad.join("\n   "));process.exit(1)}
console.log("   default: "+b.length+" built-in engines, no plugin engine; --plugin: +"+fx.length+" ("+fx.map(m=>m.id).join(", ")+") from "+FX+"; --all-plugins: "+a.length)' \
  || fail "connectors list assertions failed"

echo "3. plugins list --check: every installed plugin loads"
$BIN plugins list --check --json > plugins.json || fail "plugins list --check exited $?"
node -e '
const rows=JSON.parse(require("fs").readFileSync("plugins.json","utf8"));
if(!rows.some(r=>r.name==="@portara-io/plugin-fixture"&&r.status==="ok")) process.exit(1);
console.log("   "+rows.map(r=>r.name+" "+r.status).join(", "))' || fail "fixture plugin not ok"

echo "4. a missing package exits 3 with the install hint"
sed "s#'@portara-io/plugin-fixture'#not-installed-xyz#" "$EXAMPLE" > missing.yml
grep -q 'plugins: \[not-installed-xyz\]' missing.yml || fail "could not build the missing-plugin pipeline"
for args in "validate missing.yml" "extract missing.yml --out x.ndjson"; do
  set +e
  out=$($BIN $args 2>&1); code=$?
  set -e
  [ "$code" -eq 3 ] || fail "$args: a missing plugin should exit 3, got $code"
  grep -q 'npm install not-installed-xyz' <<<"$out" || fail "$args: no install hint in: $out"
done
[ ! -e x.ndjson ] || fail "extract wrote output although its plugin is missing"
echo "   validate and extract: exit 3, \"npm install not-installed-xyz\", nothing extracted"

echo "5. a plugin that reuses a built-in engine id exits 3"
mkdir -p dup-csv
cat > dup-csv/package.json <<'JSON'
{ "name": "dup-csv", "version": "1.0.0", "private": true, "type": "module", "main": "./index.js" }
JSON
cat > dup-csv/index.js <<'JS'
export const portaraPlugin = {
  apiVersion: 1,
  name: 'dup-csv',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'csv',
        kind: 'source',
        displayName: 'A second csv',
        version: '1.0.0',
        configSchema: { type: 'object' },
        capabilities: { incremental: false, cursorKinds: [], declaredSchema: false },
        examples: [{ title: 'empty', config: {} }],
      },
      create: () => {
        throw new Error('never created')
      },
    },
  ],
}
JS
sed "s#'@portara-io/plugin-fixture'#./dup-csv#" "$EXAMPLE" > dup.yml
set +e
out=$($BIN validate dup.yml 2>&1); code=$?
set -e
[ "$code" -eq 3 ] || fail "a duplicate id should exit 3, got $code"
grep -q 'source "csv" is already registered by builtin' <<<"$out" || fail "the duplicate message does not name builtin: $out"
echo "   validate: exit 3, $(grep -o 'source "csv" is already registered by builtin[^;]*' <<<"$out")"

echo "6. transform ignores plugins: and runs on the missing-plugin pipeline"
cat >> missing.yml <<'YAML'
transforms:
  - rules:
      - when: 'true'
        set: { tag: seen }
YAML
$BIN transform missing.yml --in "$WORK/rows.ndjson" --out clean.ndjson --json > /dev/null \
  || fail "transform on the missing-plugin pipeline exited $?"
node -e '
const rows=require("fs").readFileSync("clean.ndjson","utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row");
if(rows.length!==3||rows.some(r=>r.row.payload.tag!=="seen")) process.exit(1)' || fail "transform output is wrong"
echo "   transform: exit 0, 3 rows tagged"

echo "verify-plugins: ok"
