#!/usr/bin/env bash
# M5.75 verify: the postgres SOURCE engine end to end. A 100k-row table is extracted ->
# transformed -> loaded (merge) into a second table; a rerun from a cursor file forces an
# overlapping keyset window whose re-read rows carry identical keys, and the target still
# holds exactly 100k rows. A no-primary-key table with duplicate rows extracts to the same
# content-hash key sequence twice. Built on examples/postgres-nightly-sync.yml.
#
# Postgres comes from one of two places:
#   1. default: a throwaway `docker run postgres:16` on a random host port, removed on exit
#      (needs docker able to run or pull postgres:16).
#   2. PORTARA_VERIFY_PG_URL=postgres://user[:pw]@host:port/db  (a plain URL, no query string) skips docker entirely. It must be
#      a THROWAWAY database: the script creates and drops three run-unique tables in it
#      (public.verify_m575_{src,dst,nopk}_<pid>), and also drops them first, but never
#      touches other tables. Needs the `psql` CLI on PATH.
# Run from anywhere; needs pnpm and node.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
EXAMPLE="$ROOT/examples/postgres-nightly-sync.yml"
WORK="$(mktemp -d)"
PGC=""
SRC="verify_m575_src_$$"
DST="verify_m575_dst_$$"
NOPK="verify_m575_nopk_$$"
ROWS=100000
PG_OVERRIDE="${PORTARA_VERIFY_PG_URL:-}"
fail() { echo "   $*"; exit 1; }

PSQL() {
  if [ -n "$PG_OVERRIDE" ]; then psql "$PG_OVERRIDE" -v ON_ERROR_STOP=1 -tAc "$1"
  else docker exec "$PGC" psql -U postgres -d portara -v ON_ERROR_STOP=1 -tAc "$1"; fi
}
drop_tables() { PSQL "DROP TABLE IF EXISTS public.$SRC, public.$DST, public.$NOPK"; }
cleanup() {
  if [ -n "$PG_OVERRIDE" ]; then drop_tables >/dev/null 2>&1 || true; fi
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
  drop_tables >/dev/null
  PG_URL="$PG_OVERRIDE"
  echo "   using the override database (throwaway), tables public.{$SRC,$DST,$NOPK}"
else
  docker info >/dev/null 2>&1 || fail "no postgres available: start docker (postgres:16 must be pullable) or set PORTARA_VERIFY_PG_URL to a throwaway database"
  PGC=$(docker run -d -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=portara -p 127.0.0.1:0:5432 postgres:16) \
    || fail "docker could not start postgres:16: make it available or set PORTARA_VERIFY_PG_URL to a throwaway database"
  [ -n "$PGC" ] || fail "docker returned no container id: set PORTARA_VERIFY_PG_URL to a throwaway database instead"
  sleep 1
  [ "$(docker inspect "$PGC" --format '{{.State.Running}}')" = "true" ] \
    || fail "postgres:16 exited immediately: $(docker logs --tail 5 "$PGC" 2>&1 | tr '\n' ' ')"
  PORT=$(docker inspect "$PGC" --format '{{ (index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort }}')
  PG_URL="postgres://postgres:pw@127.0.0.1:$PORT/portara"
  ready=0
  for _ in $(seq 1 30); do
    # -h 127.0.0.1: the init phase listens on the unix socket only, so a socket probe can pass early.
    if docker exec "$PGC" psql -h 127.0.0.1 -U postgres -d portara -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
  done
  [ "$ready" -eq 1 ] || fail "postgres:16 did not become ready over TCP: $(docker logs --tail 5 "$PGC" 2>&1 | tr '\n' ' ')"
  echo "   postgres:16 in container on 127.0.0.1:$PORT"
fi
# The example's two DSNs: source and target live in the same throwaway database.
export CRM_URL="$PG_URL" DW_URL="$PG_URL"

echo "2. seed $ROWS rows (customer_id PK, updated_at one second apart) and a no-PK table with duplicates"
PSQL "CREATE TABLE public.$SRC (customer_id integer PRIMARY KEY, name text NOT NULL, email text,
        balance numeric(12,2), updated_at timestamp NOT NULL);
      INSERT INTO public.$SRC
        SELECT i, 'customer ' || i, CASE WHEN i % 7 = 0 THEN NULL ELSE 'c' || i || '@example.test' END,
               round((i * 1.37)::numeric % 10000, 2), timestamp '2026-01-01 00:00:00' + i * interval '1 second'
        FROM generate_series(1, $ROWS) AS i;
      CREATE TABLE public.$NOPK (label text NOT NULL, qty integer NOT NULL);
      INSERT INTO public.$NOPK VALUES ('apple', 1), ('apple', 1), ('pear', 2), ('apple', 1),
        ('fig', 3), ('pear', 2), ('kiwi', 4);" >/dev/null
[ "$(PSQL "select count(*) from public.$SRC")" = "$ROWS" ] || fail "seed did not insert $ROWS rows"
[ "$(PSQL "select count(*) - count(distinct (label, qty)) from public.$NOPK")" = "3" ] \
  || fail "no-PK table should hold 3 duplicate rows"
echo "   $ROWS rows in public.$SRC, 7 rows (3 duplicates) in public.$NOPK"

echo "3. validate the example (exit 0)"
$BIN validate "$EXAMPLE" --json >/dev/null || fail "examples/postgres-nightly-sync.yml does not validate"
echo "   examples/postgres-nightly-sync.yml is valid"

cd "$WORK"
# The chain's pipeline: the example on run-unique tables, plus a passthrough-style transform.
sed -e "/^  id: crm$/,/^incremental:/s/^  table: customers$/  table: $SRC/" \
    -e "/^  id: dw$/,/^  write:/s/^  table: customers$/  table: public.$DST/" "$EXAMPLE" > p.yml
cat >> p.yml <<'YML'
transforms:
  - map:
      name: { cast: string }
YML
grep -q "table: $SRC" p.yml && grep -q "table: public.$DST" p.yml || fail "could not derive the chain pipeline"
$BIN validate p.yml --json >/dev/null || fail "the derived chain pipeline does not validate"

echo "4. extract -> transform -> load (merge) into public.$DST"
$BIN extract p.yml --out x-1.ndjson --cursor-file cursors-1.json --json > ex-1.json \
  || fail "extract 1 failed: $(cat ex-1.json)"
$BIN transform p.yml --in x-1.ndjson --out clean-1.ndjson --json > tr-1.json || fail "transform 1 failed: $(cat tr-1.json)"
$BIN load p.yml --in clean-1.ndjson --json > ld-1.json || fail "load 1 failed: $(cat ld-1.json)"
node -e '
const fs=require("fs"), n=Number(process.argv[1]);
const rows=fs.readFileSync("x-1.ndjson","utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row);
const t=JSON.parse(fs.readFileSync("tr-1.json","utf8")), l=JSON.parse(fs.readFileSync("ld-1.json","utf8"));
const c=JSON.parse(fs.readFileSync("cursors-1.json","utf8"));
const bad=[];
if(rows.length!==n) bad.push("extracted "+rows.length+" rows, expected "+n);
if(new Set(rows.map(r=>r.meta.idempotencyKey)).size!==n) bad.push("keys are not unique across the extract");
if(t.rows.ok!==n||t.rows.failed!==0) bad.push("transform "+JSON.stringify(t.rows));
if(!l.ok||l.aborted||l.dryRun||l.rows.written!==n||l.rows.rejected!==0) bad.push("load "+JSON.stringify(l.rows));
const cur=Object.values(c)[0];
if(!cur||cur.kind!=="keyset"||cur.value===undefined) bad.push("cursor file holds no keyset cursor: "+JSON.stringify(c));
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}' "$ROWS" || fail "run 1 assertions failed"
N1=$(PSQL "select count(*) from public.$DST")
[ "$N1" = "$ROWS" ] || fail "target holds $N1 rows, expected $ROWS"
echo "   extracted, transformed and merged $ROWS rows; target holds $N1; cursor file written"

echo "5. rerun from a cursor ~90% through the range: the overlapping window re-reads with identical keys"
# The cursor names row 90000's updated_at; the engine resumes inclusively from it less the 1h
# overlap, so the window starts at row 86400 and every row in it was already read by run 1.
node -e '
const fs=require("fs");
const c=JSON.parse(fs.readFileSync("cursors-1.json","utf8")), stream=Object.keys(c)[0];
const row=fs.readFileSync("x-1.ndjson","utf8").trim().split("\n").map(JSON.parse)
  .find(r=>r.type==="row"&&r.row.payload.customer_id===90000);
if(!row){console.error("   row 90000 missing from run 1");process.exit(1)}
fs.writeFileSync("cursors-2.json",JSON.stringify({[stream]:{kind:"keyset",value:row.row.payload.updated_at}}))' \
  || fail "could not write the overlapping cursor file"
$BIN extract p.yml --out x-2.ndjson --cursor-file cursors-2.json --json > ex-2.json \
  || fail "extract 2 failed: $(cat ex-2.json)"
$BIN transform p.yml --in x-2.ndjson --out clean-2.ndjson --json > tr-2.json || fail "transform 2 failed: $(cat tr-2.json)"
$BIN load p.yml --in clean-2.ndjson --json > ld-2.json || fail "load 2 failed: $(cat ld-2.json)"
OVERLAP=$(node -e '
const fs=require("fs");
const rows=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row);
const first=new Map(rows("x-1.ndjson").map(r=>[r.payload.customer_id,r.meta.idempotencyKey]));
const second=rows("x-2.ndjson"), l=JSON.parse(fs.readFileSync("ld-2.json","utf8"));
const ids=second.map(r=>r.payload.customer_id);
const bad=[];
if(second.length!==100000-86400+1) bad.push("window holds "+second.length+" rows, expected 13601 (rows 86400..100000)");
if(Math.min(...ids)!==86400||Math.max(...ids)!==100000) bad.push("window spans "+Math.min(...ids)+".."+Math.max(...ids));
const diff=second.filter(r=>first.get(r.payload.customer_id)!==r.meta.idempotencyKey);
if(diff.length) bad.push(diff.length+" overlap rows changed key, e.g. customer "+diff[0].payload.customer_id);
if(!l.ok||l.rows.written!==second.length||l.rows.rejected!==0) bad.push("load 2 "+JSON.stringify(l.rows));
if(bad.length){console.error("   "+bad.join("; "));process.exit(1)}
process.stdout.write(String(second.length))') || fail "overlap assertions failed"
N2=$(PSQL "select count(*) from public.$DST")
D2=$(PSQL "select count(distinct customer_id) from public.$DST")
[ "$N2" = "$ROWS" ] || fail "after the overlapping rerun the target holds $N2 rows, expected exactly $ROWS"
[ "$D2" = "$ROWS" ] || fail "duplicates after merge: $N2 rows, $D2 distinct customer_id"
echo "   $OVERLAP overlap rows re-read with identical keys; target still $N2 rows, $D2 distinct"

echo "6. no-PK table extracted twice: byte-identical content-hash key sequences"
sed -e "/^  id: crm$/,/^incremental:/s/^  table: customers$/  table: $NOPK/" -e '/^incremental:/d' "$EXAMPLE" > nopk.yml
grep -q "table: $NOPK" nopk.yml || fail "could not derive the no-PK pipeline"
for i in 1 2; do
  $BIN extract nopk.yml --out nopk-$i.ndjson --json > nx-$i.json || fail "no-PK extract $i failed: $(cat nx-$i.json)"
  node -e '
const fs=require("fs");
const keys=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row.meta.idempotencyKey);
fs.writeFileSync(process.argv[2],keys.join("\n")+"\n")' nopk-$i.ndjson keys-$i.txt
done
cmp keys-1.txt keys-2.txt || fail "the two no-PK extracts produced different key sequences"
NK=$(wc -l < keys-1.txt | tr -d ' ')
UK=$(sort -u keys-1.txt | wc -l | tr -d ' ')
[ "$NK" = "7" ] || fail "no-PK extract holds $NK keys, expected 7"
[ "$UK" = "7" ] || fail "duplicate rows share a key ($UK distinct of $NK): the occurrence counter did not apply"
echo "   $NK keys, $UK distinct, identical in order across both runs"

echo "verify-m5.75: OK"
