#!/usr/bin/env bash
# M4 verify: extract -> transform (casts, product rules, lookup) on a synthesized orders
# export. The transform must be a pure function of its input: byte-identical twice,
# the poison row routed to the failed file, and the same result through a pipe.
# Run from anywhere; needs pnpm. No network, no real data.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
EXAMPLE="$ROOT/examples/transform-orders.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail() { echo "   $*"; exit 1; }

echo "0. build"
pnpm build >/dev/null

echo "1. synthesize a 30-row orders export with one poison row (a product with no warehouse)"
mkdir -p "$WORK/orders" && cd "$WORK"
cp "$EXAMPLE" p.yml
{
  printf 'Date,OrderNo,Total,Product\n'
  for i in $(seq 1 30); do
    case $((i % 4)) in
      0) m="CRIME NOVEL $i" ;;
      1) m="Lined notebook $i" ;;
      2) m="JIGSAW PUZZLE" ;;
      *) m="Desk lamp $i" ;;
    esac
    # Three decimals on purpose: the transform must round the total to two.
    amt="$i.$((i % 10))$((i % 7))5"
    [ "$i" -eq 17 ] && m="Grand Piano"
    printf '2026-04-%02d,%d,%s,%s\n' "$((i % 28 + 1))" "$((1000 + i))" "$amt" "$m"
  done
} > orders/april.csv
[ "$(wc -l < orders/april.csv)" -eq 31 ] || fail "expected header + 30 rows"
echo "   30 rows, row 17 is 'Grand Piano', which the lookup cannot place"

echo "2. extract twice: identical keys"
$BIN extract p.yml --out tx-a.ndjson --json > ex-a.json
$BIN extract p.yml --out tx-b.ndjson --json >/dev/null
node -e '
const fs=require("fs");
const k=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row.meta.idempotencyKey);
const a=k("tx-a.ndjson"),b=k("tx-b.ndjson");
if(a.length!==30||a.join()!==b.join()||new Set(a).size!==30) process.exit(1)' \
  || fail "extract keys differ or are not 30 unique"
echo "   30 unique keys, identical twice"

echo "3. transform twice: byte-identical clean and failed files"
$BIN transform p.yml --in tx-a.ndjson --out clean-1.ndjson --json > rep-1.json
$BIN transform p.yml --in tx-a.ndjson --out clean-2.ndjson --json > rep-2.json
cmp clean-1.ndjson clean-2.ndjson || fail "clean files differ"
cmp clean-1.failed.ndjson clean-2.failed.ndjson || fail "failed files differ"
echo "   transform is a pure function of its input"

echo "4. report: counts balance, poison row failed, cursor carried through"
node -e '
const fs=require("fs");
const r=JSON.parse(fs.readFileSync("rep-1.json","utf8"));
const kinds=l=>JSON.parse(l);
const lines=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(kinds);
const e=JSON.parse(fs.readFileSync("ex-a.json","utf8"));
const x=r.rows;
const bad=[];
if(!r.ok) bad.push("report not ok");
if(x.read!==x.ok+x.failed+x.dropped) bad.push("rows do not balance");
if(x.read!==30||x.ok!==29||x.failed!==1||x.dropped!==0) bad.push("expected 30/29/1/0, got "+JSON.stringify(x));
const ek=(e.cursor??e.streams?.[0]?.cursor)?.kind;
if(r.cursor.kind!==ek) bad.push("cursor "+r.cursor.kind+" vs extract "+ek);
const clean=lines("clean-1.ndjson").filter(l=>l.type==="row").map(l=>l.row.payload);
if(clean.length!==29) bad.push("clean row count");
if(clean.some(p=>typeof p.orderNo!=="string"||!/^\d+\.\d\d$/.test(p.total))) bad.push("map did not cast");
if(!clean.some(p=>p.category==="books"&&p.warehouse==="North")) bad.push("rules/lookup missing");
if(!clean.some(p=>p.category==="other"&&p.warehouse==="Unassigned")) bad.push("catch-all missing");
const fl=lines("clean-1.failed.ndjson").filter(l=>l.failure);
if(fl.length!==1||fl[0].failure.errorClass!=="terminal") bad.push("failed file should hold 1 terminal failure");
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}' \
  || fail "report assertions failed"
echo "   read 30 = ok 29 + failed 1 + dropped 0; cursor kind matches extract"

echo "5. pipe: extract --out - | transform --in - gives the same rows"
$BIN extract p.yml --out - --json 2>/dev/null | $BIN transform p.yml --in - --out piped.ndjson --json > rep-pipe.json
node -e '
const fs=require("fs");
const a=JSON.parse(fs.readFileSync("rep-1.json","utf8")).rows, b=JSON.parse(fs.readFileSync("rep-pipe.json","utf8")).rows;
if(JSON.stringify(a)!==JSON.stringify(b)) process.exit(1)' || fail "piped counts differ from the file run"
# runId, batchId and extractedAt belong to each extract run; keys and payloads must match.
rows_of() { node -e 'process.stdout.write(require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter((l)=>l.includes("\"type\":\"row\"")).map((l)=>{const r=JSON.parse(l).row;return JSON.stringify([r.meta.idempotencyKey,r.payload])}).join("\n"))' "$1"; }
cmp <(rows_of clean-1.ndjson) <(rows_of piped.ndjson) || fail "piped rows differ from the file run"
echo "   same counts and same rows through the pipe"

echo "6. validate: example passes, a bogus cast exits 3"
$BIN validate p.yml --json >/dev/null
sed 's/cast: decimal/cast: money/' p.yml > bad.yml
set +e
$BIN validate bad.yml --json >/dev/null 2>&1; code=$?
set -e
[ "$code" -eq 3 ] || fail "bogus cast should exit 3, got $code"
echo "   exit 0 and exit 3"

echo "verify-m4: all 7 stages passed"
