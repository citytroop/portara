#!/usr/bin/env bash
# M5 verify: the binder-free end-to-end proof. extract -> transform -> load into Postgres,
# run twice over an overlapping window (merge is stable: no duplicates), a duplicate-key
# append is rejected row by row, a dry-run against the existing table plans nothing, and a
# file destination is byte-identical on a replace rerun. No binder involved.
#
# Postgres comes from one of two places:
#   1. default: a throwaway `docker run postgres:16` on a random host port, removed on exit
#      (needs docker able to run or pull postgres:16).
#   2. PORTARA_VERIFY_PG_URL=postgres://user[:pw]@host:port/db  (a plain URL, no query string) skips docker entirely. It must be
#      a THROWAWAY database: the script creates and drops one run-unique table in it
#      (public.verify_m5_<pid>), and also drops it first, but never touches other tables.
#      Needs the `psql` CLI on PATH.
# Run from anywhere; needs pnpm and node.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
EXAMPLE="$ROOT/examples/quickstart/pipeline.yml"
WORK="$(mktemp -d)"
PGC=""
TABLE="verify_m5_$$"
PG_OVERRIDE="${PORTARA_VERIFY_PG_URL:-}"
fail() { echo "   $*"; exit 1; }

PSQL() {
  if [ -n "$PG_OVERRIDE" ]; then psql "$PG_OVERRIDE" -v ON_ERROR_STOP=1 -tAc "$1"
  else docker exec "$PGC" psql -U postgres -d portara -v ON_ERROR_STOP=1 -tAc "$1"; fi
}
cleanup() {
  if [ -n "$PG_OVERRIDE" ]; then PSQL "DROP TABLE IF EXISTS public.$TABLE" >/dev/null 2>&1 || true; fi
  if [ -n "$PGC" ]; then docker rm -f "$PGC" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "0. build"
pnpm build >/dev/null

echo "1. postgres"
if [ -n "$PG_OVERRIDE" ]; then
  command -v psql >/dev/null 2>&1 || fail "PORTARA_VERIFY_PG_URL is set but the psql CLI is not on PATH"
  export PGOPTIONS="-c client_min_messages=warning"
  PSQL 'select 1' >/dev/null || fail "cannot connect with PORTARA_VERIFY_PG_URL"
  PSQL "DROP TABLE IF EXISTS public.$TABLE" >/dev/null
  export PG_URL="$PG_OVERRIDE"
  echo "   using the override database (throwaway), table public.$TABLE"
else
  docker info >/dev/null 2>&1 || fail "no postgres available: start docker (postgres:16 must be pullable) or set PORTARA_VERIFY_PG_URL to a throwaway database"
  PGC=$(docker run -d -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=portara -p 127.0.0.1:0:5432 postgres:16) \
    || fail "docker could not start postgres:16: make it available or set PORTARA_VERIFY_PG_URL to a throwaway database"
  [ -n "$PGC" ] || fail "docker returned no container id: set PORTARA_VERIFY_PG_URL to a throwaway database instead"
  sleep 1
  [ "$(docker inspect "$PGC" --format '{{.State.Running}}')" = "true" ] \
    || fail "postgres:16 exited immediately: $(docker logs --tail 5 "$PGC" 2>&1 | tr '\n' ' ')"
  PORT=$(docker inspect "$PGC" --format '{{ (index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort }}')
  export PG_URL="postgres://postgres:pw@127.0.0.1:$PORT/portara"
  ready=0
  for _ in $(seq 1 30); do
    # -h 127.0.0.1: the init phase listens on the unix socket only, so a socket probe can pass early.
    if docker exec "$PGC" psql -h 127.0.0.1 -U postgres -d portara -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
  done
  [ "$ready" -eq 1 ] || fail "postgres:16 did not become ready over TCP: $(docker logs --tail 5 "$PGC" 2>&1 | tr '\n' ' ')"
  echo "   postgres:16 in container on 127.0.0.1:$PORT"
fi
FQ="public.$TABLE"

echo "2. synthesize the 30-row orders export (row 17 is the poison row, every tenth order is cancelled)"
cd "$WORK"
# The quickstart recipe as shipped, pointed at this run's file and table.
sed -e "s#\./examples/quickstart/orders\.csv#./orders.csv#" -e "s/public\.orders/$FQ/" "$EXAMPLE" > p.yml
grep -q "path: ./orders.csv" p.yml || fail "could not point the example at the synthesized file"
grep -q "table: $FQ" p.yml || fail "could not point the example at the run table"
sed 's/mode: merge/mode: append/' p.yml > p-append.yml
grep -q "mode: append" p-append.yml || fail "could not derive the append variant"
{
  printf 'order_id,ordered_on,customer,country,quantity,unit_price,status\n'
  for i in $(seq 1 30); do
    qty=$((i % 5 + 1))
    status=shipped
    [ $((i % 10)) -eq 0 ] && status=cancelled
    # The poison row: a quantity the integer cast refuses.
    [ "$i" -eq 17 ] && qty=two
    printf '%d,2026-04-%02d,Customer %d,GB,%s,%d.%d5,%s\n' "$((1000 + i))" "$((i % 28 + 1))" "$i" "$qty" "$i" "$((i % 10))" "$status"
  done
} > orders.csv
[ "$(wc -l < orders.csv)" -eq 31 ] || fail "expected header + 30 rows"
echo "   30 rows"

echo "3. extract -> transform -> load (merge), counts from the reports"
$BIN extract p.yml --out rows-1.ndjson --json >/dev/null
$BIN transform p.yml --in rows-1.ndjson --out clean-1.ndjson --json > tr-1.json
$BIN load p.yml --in clean-1.ndjson --json > ld-1.json
FIRST=$(node -e '
const fs=require("fs");
const t=JSON.parse(fs.readFileSync("tr-1.json","utf8")), l=JSON.parse(fs.readFileSync("ld-1.json","utf8"));
const bad=[];
if(!l.ok||l.aborted||l.dryRun) bad.push("load report not a clean write");
if(t.rows.read!==30||t.rows.failed!==1||t.rows.dropped!==3||t.rows.ok!==26) bad.push("transform should read 30, fail exactly the poison row and drop the 3 cancelled orders: "+JSON.stringify(t.rows));
if(l.rows.read!==t.rows.ok) bad.push("load read "+l.rows.read+" != transform ok "+t.rows.ok);
if(l.rows.written!==t.rows.ok||l.rows.rejected!==0) bad.push("load wrote/rejected "+JSON.stringify(l.rows));
if(!l.ddl.createTable) bad.push("managed ddl should have created the table");
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}
process.stdout.write(String(l.rows.written))') || fail "run 1 assertions failed"
N1=$(PSQL "select count(*) from $FQ")
[ "$N1" = "$FIRST" ] || fail "table holds $N1 rows, load reported $FIRST written"
echo "   transform failed 1 poison row and dropped 3 cancelled orders, load wrote $FIRST, table holds $N1"

echo "4. second chain over an overlapping window (10 more rows): merge is stable"
{
  for i in $(seq 1 10); do
    printf '%d,2026-05-%02d,Customer M%d,IE,1,%d.50,shipped\n' "$((2000 + i))" "$i" "$i" "$i"
  done
} >> orders.csv
$BIN extract p.yml --out rows-2.ndjson --json >/dev/null
$BIN transform p.yml --in rows-2.ndjson --out clean-2.ndjson --json > tr-2.json
$BIN load p.yml --in clean-2.ndjson --json > ld-2.json
EXPECT=$(node -e '
const fs=require("fs");
const keys=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row.meta.idempotencyKey);
const l=JSON.parse(fs.readFileSync("ld-2.json","utf8")), t=JSON.parse(fs.readFileSync("tr-2.json","utf8"));
const u=new Set([...keys("clean-1.ndjson"),...keys("clean-2.ndjson")]);
const bad=[];
if(!l.ok||l.rows.rejected!==0||l.rows.written!==t.rows.ok) bad.push("run 2 report "+JSON.stringify(l.rows));
if(u.size!==keys("clean-2.ndjson").length) bad.push("second window is not a superset of the first");
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}
process.stdout.write(String(u.size))') || fail "run 2 assertions failed"
N2=$(PSQL "select count(*) from $FQ")
D2=$(PSQL "select count(distinct _portara_key) from $FQ")
[ "$N2" = "$EXPECT" ] || fail "expected $EXPECT rows (union of both windows), table has $N2"
[ "$N2" = "$D2" ] || fail "duplicate keys: count $N2 vs distinct $D2"
[ "$N2" -gt "$N1" ] || fail "second run added no rows"
echo "   table $N1 -> $N2 rows (the union of both windows), $D2 distinct keys"

echo "5. append rerun of the first clean file: every row is a duplicate-key reject"
set +e
$BIN load p-append.yml --in clean-1.ndjson --failed dup.failed.ndjson --json > ld-3.json; code=$?
set -e
[ "$code" -eq 0 ] || fail "append rerun should exit 0 (rejects are not a halt), got $code"
node -e '
const fs=require("fs");
const l=JSON.parse(fs.readFileSync("ld-3.json","utf8")), first=Number(process.argv[1]);
const f=fs.readFileSync("dup.failed.ndjson","utf8").trim().split("\n").filter(Boolean).map(JSON.parse).filter(r=>r.failure);
const bad=[];
if(l.rows.written!==0||l.rows.rejected!==first) bad.push("expected 0 written / "+first+" rejected, got "+JSON.stringify(l.rows));
if(f.length!==first) bad.push("failed stream holds "+f.length+" rejects, expected "+first);
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}' "$FIRST" || fail "duplicate-reject assertions failed"
N3=$(PSQL "select count(*) from $FQ")
[ "$N3" = "$N2" ] || fail "append rerun changed the table: $N2 -> $N3"
echo "   $FIRST rejected into the failed stream, table unchanged at $N3"

echo "6. dry-run against the existing table plans nothing"
$BIN load p.yml --in clean-2.ndjson --dry-run --json > dry.json
node -e '
const l=JSON.parse(require("fs").readFileSync("dry.json","utf8"));
if(!l.ok||!l.dryRun||!Array.isArray(l.ddl.statements)||l.ddl.statements.length!==0||l.ddl.createTable||l.rows.written!==0) process.exit(1)' \
  || fail "dry-run should report ddl.statements == [] and write nothing"
[ "$(PSQL "select count(*) from $FQ")" = "$N3" ] || fail "dry-run changed the table"
echo "   ddl.statements is empty, nothing written"

echo "7. file destination: replace twice, byte-identical output"
sed -e '/^target:/,/^  ddl: managed/d' p.yml > pf.yml
cat >> pf.yml <<'YML'
target:
  id: ndjson-out
  type: ndjson
  path: ./out/orders.ndjson
  write: { mode: replace }
YML
$BIN validate pf.yml --json >/dev/null || fail "file-destination variant does not validate"
$BIN load pf.yml --in clean-2.ndjson --json > f-1.json
cp out/orders.ndjson out-1.ndjson
$BIN load pf.yml --in clean-2.ndjson --json > f-2.json
cmp out-1.ndjson out/orders.ndjson || fail "replace rerun changed the file"
node -e '
const fs=require("fs"), l=JSON.parse(fs.readFileSync("f-2.json","utf8")), t=JSON.parse(fs.readFileSync("tr-2.json","utf8"));
if(!l.ok||l.rows.written!==t.rows.ok||l.rows.rejected!==0) process.exit(1)' || fail "file load report wrong"
echo "   identical across two replace runs"

echo "verify-m5: OK"
