#!/usr/bin/env bash
# M3 verify: draft and introspect driven from a plain shell with --json
# and exit codes alone — from a sample CSV, through the field-map route, and from a
# local fixture REST API. No value from any sample may appear in any output.
# Run from anywhere; needs pnpm and curl. Writes examples/drafted/*.yml.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
WORK="$(mktemp -d)"
SERVER_PID=
trap 'rm -rf "$WORK"; if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; fi' EXIT
SENTINEL="ZQX-SENTINEL-7731"
no_sentinel() { if grep -rq "$SENTINEL" "$@"; then echo "   sentinel value leaked into $*"; exit 1; fi; }
status() { node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(r.status)'; }
mkdir -p "$ROOT/examples/drafted"

echo "1. build + checks"
pnpm build >/dev/null && pnpm typecheck >/dev/null && pnpm lint >/dev/null && pnpm test >/dev/null

echo "2. every built-in manifest declares interface"
$BIN connectors list --json | node -e '
const ms = JSON.parse(require("fs").readFileSync(0, "utf8"))
// The allowed values come from the schema, so a new interface (M5.75 added "database")
// does not leave this check behind.
const schema = JSON.parse(require("fs").readFileSync("packages/core/schemas/connector-manifest.schema.json", "utf8"))
const kinds = schema.properties.interface.enum
if (ms.length === 0) { console.error("no manifests listed"); process.exit(1) }
for (const m of ms) if (!kinds.includes(m.interface)) { console.error("no interface:", m.id, "(not one of", kinds.join("/") + ")"); process.exit(1) }'
echo "   ok"

echo "3. from a sample CSV: needs-answers → answers → complete → validate → extract twice → introspect"
mkdir -p "$WORK/csv" && cd "$WORK/csv"
# Every day is at most 11, so dd/MM and MM/dd both fit and the date question is asked.
{ printf 'Id;Date;Amount;Memo\n'; for i in $(seq 1 30); do printf '%d;%02d/04/2026;%d,50;%s-%d\n' "$i" "$((i % 11 + 1))" "$i" "$SENTINEL" "$i"; done; } > jan.csv
# Without --type the first round asks only which engine reads the file; the detected one is the default.
$BIN draft jan.csv --json > r0.json; [ "$(status < r0.json)" = needs-answers ]
node -e 'const r=JSON.parse(require("fs").readFileSync("r0.json","utf8")); const q=r.questions; if(q.length!==1||q[0].property!=="/source/type"||q[0].default!=="csv") process.exit(1)' \
  || { echo "   the first round should ask only /source/type, default csv"; exit 1; }
$BIN draft jan.csv --type csv --json > r1.json; [ "$(status < r1.json)" = needs-answers ]
node -e 'const r=JSON.parse(require("fs").readFileSync("r1.json","utf8")); for (const p of ["/source/fields/Date/pattern","/source/fields/Amount"]) if(!r.questions.some(q=>q.property===p)) { console.error("   no question at", p); process.exit(1) }'
cat > a.json <<'JSON'
{ "/source/type": "csv", "/pipeline": "jan", "/source/id": "jan", "/source/path": "./jan.csv", "/source/options/headerRow": 1,
  "/source/fields/Date/pattern": "dd/MM/yyyy", "/source/fields/Amount": { "type": "decimal", "decimalSeparator": "," }, "/key/fields": ["Id"] }
JSON
$BIN draft jan.csv --answers a.json --out p.yml --json > r2.json; [ "$(status < r2.json)" = complete ]
$BIN validate p.yml --json >/dev/null
$BIN extract p.yml --out o1.ndjson --json >/dev/null && $BIN extract p.yml --out o2.ndjson --json >/dev/null
node -e 'const fs=require("fs");const k=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row.meta.idempotencyKey);const a=k("o1.ndjson"),b=k("o2.ndjson");if(a.join()!==b.join()||a.length!==30||new Set(a).size!==30)process.exit(1)'
$BIN introspect p.yml --work-dir .portara --json > i.json
node -e 'const r=JSON.parse(require("fs").readFileSync("i.json","utf8")); if(!r.profile.streams[0].candidateKeys.some(k=>k.join()==="Id")) process.exit(1)'
no_sentinel r0.json r1.json r2.json i.json p.yml .portara/profiles
cp p.yml "$ROOT/examples/drafted/csv.yml"
cd "$ROOT"
echo "   30 rows, 30 keys, identical twice; profile names Id as the key; no value leaked"

echo "4. field-map route: the answers map columns to new names; an unmapped column stays unmapped"
cd "$WORK/csv"
cat > b.json <<'JSON'
{ "/pipeline": "mapped", "/source/id": "mapped", "/source/path": "./jan.csv",
  "/source/options/headerRow": 1, "/source/fields/Date/pattern": "dd/MM/yyyy", "/source/fields/Amount": { "type": "decimal", "decimalSeparator": "," },
  "/source/fieldMap/total": { "negate": "Amount" }, "/source/fieldMap/orderDate": "Date", "/source/fieldMap/note": "Memo", "/source/fieldMap/-": "",
  "/key/fields": ["orderDate", "total"] }
JSON
$BIN draft jan.csv --type csv --answers b.json --out mapped.yml --json > r3.json; [ "$(status < r3.json)" = complete ]
grep -q 'fieldMap:' mapped.yml
# The detection legitimately types Id under `fields`; what must not happen is a mapping from it.
node -e 'const m=JSON.parse(require("fs").readFileSync("r3.json","utf8")).pipeline.source.fieldMap; if(JSON.stringify(m).includes("Id")) process.exit(1)' \
  || { echo "   Id was mapped"; exit 1; }
$BIN validate mapped.yml --json >/dev/null
$BIN extract mapped.yml --out m1.ndjson --json >/dev/null && $BIN extract mapped.yml --out m2.ndjson --json >/dev/null
node -e 'const fs=require("fs");const read=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row);const a=read("m1.ndjson"),b=read("m2.ndjson");const k=x=>x.map(r=>r.meta.idempotencyKey);if(a.length!==30||new Set(k(a)).size!==30||k(a).join()!==k(b).join()||a.some(r=>Object.keys(r.payload).sort().join()!=="note,orderDate,total"||!r.payload.total.startsWith("-")))process.exit(1)' \
  || { echo "   the mapped rows are not 30 records of note, orderDate and a negated total with stable keys"; exit 1; }
no_sentinel r3.json mapped.yml
cp mapped.yml "$ROOT/examples/drafted/csv-mapped.yml"
cd "$ROOT"
echo "   30 mapped rows, 30 keys over the mapped record, identical twice; Id not mapped"

echo "5. from a local REST API: sample response → draft → validate → extract twice → introspect"
mkdir -p "$WORK/api" && cd "$WORK/api"
# Only id is unique (updated_at repeats every five records), so the key is pre-filled, not a choice.
node -e '
const http=require("http");const s=http.createServer((req,res)=>{const p=Number(new URL(req.url,"http://x").searchParams.get("page")??"1");res.setHeader("content-type","application/json");res.end(JSON.stringify({data:p===1?Array.from({length:25},(_,i)=>({id:i+1,updated_at:`2026-01-${String(i%5+1).padStart(2,"0")}`,name:"'"$SENTINEL"'"})):[]}))});
s.listen(0,"127.0.0.1",()=>{require("fs").writeFileSync("port",String(s.address().port))})' &
SERVER_PID=$!
until [ -s port ]; do sleep 0.1; done; PORT="$(cat port)"
curl -s "http://127.0.0.1:$PORT/items?page=1" > resp.json
$BIN draft --type rest --sample-response resp.json --json > r4.json; [ "$(status < r4.json)" = needs-answers ]
node -e 'const r=JSON.parse(require("fs").readFileSync("r4.json","utf8")); const q=r.questions.find(q=>q.property==="/source/streams/0/keyFields"); if(q?.default?.join()!=="id") process.exit(1)' \
  || { echo "   keyFields should be pre-filled with id"; exit 1; }
cat > a.json <<JSON
{ "/pipeline": "api", "/source/id": "api", "/source/baseUrl": "http://127.0.0.1:$PORT", "/source/auth/strategy": "none",
  "/source/pagination/strategy": "page", "/source/pagination/size": 25, "/source/streams/0/name": "items", "/source/streams/0/request/path": "/items",
  "/source/streams/0/keyFields": ["id"], "/source/streams/1": false, "/incremental/cursorField": "updated_at" }
JSON
# The cursor question is declinable: null leaves incremental out and the draft still completes.
node -e 'const fs=require("fs");const a=JSON.parse(fs.readFileSync("a.json","utf8"));a["/incremental/cursorField"]=null;fs.writeFileSync("a-full.json",JSON.stringify(a))'
$BIN draft --type rest --sample-response resp.json --answers a-full.json --json > r4b.json; [ "$(status < r4b.json)" = complete ] \
  || { echo "   declining the cursor with null should still complete"; exit 1; }
node -e 'const r=JSON.parse(require("fs").readFileSync("r4b.json","utf8")); if(r.pipeline.incremental!==undefined||r.yaml.includes("incremental")) process.exit(1)' \
  || { echo "   a declined cursor should leave incremental out"; exit 1; }
$BIN draft --type rest --sample-response resp.json --answers a.json --out api.yml --json > r5.json; [ "$(status < r5.json)" = complete ]
$BIN validate api.yml --json >/dev/null
$BIN extract api.yml --out o1.ndjson --work-dir .portara --json >/dev/null && $BIN extract api.yml --out o2.ndjson --work-dir .portara --json >/dev/null
node -e 'const fs=require("fs");const k=f=>fs.readFileSync(f,"utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").map(r=>r.row.meta.idempotencyKey);const a=k("o1.ndjson"),b=k("o2.ndjson");if(a.join()!==b.join()||a.length!==25)process.exit(1)'
$BIN introspect api.yml --work-dir .portara --json > i.json
node -e 'const r=JSON.parse(require("fs").readFileSync("i.json","utf8")); if(r.profile.streams[0].rowsSampled!==25) process.exit(1)'
no_sentinel r4.json r4b.json r5.json i.json api.yml .portara/profiles
sed "s/127.0.0.1:$PORT/127.0.0.1:PORT/" api.yml > "$ROOT/examples/drafted/rest.yml"
kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; SERVER_PID=
cd "$ROOT"
echo "   25 rows, identical twice; profile written; no value leaked"

echo "6. a strategy added to the catalog appears in the interview"
node --input-type=module -e "
import { walkConfig } from '$ROOT/packages/config-build/dist/index.js'
import { readFileSync } from 'node:fs'
const rest = JSON.parse(readFileSync('specs/connectors.json', 'utf8')).find((m) => m.id === 'rest')
rest.configSchema.properties.auth.oneOf.push({ type: 'object', required: ['strategy', 'realm'], properties: { strategy: { const: 'foo-token' }, realm: { type: 'string' } } })
rest.strategies.auth.push({ id: 'foo-token', description: 'Made up for the verify script.', paramsSchema: {} })
const qs = walkConfig({ manifest: rest, config: { baseUrl: 'x', streams: [{ name: 's', request: { path: '/' } }] }, columns: [], askOptional: false })
const q = qs.find((q) => q.property === '/source/auth/strategy')
if (!q?.options.some((o) => o.value === 'foo-token')) process.exit(1)
"
echo "   foo-token offered"

echo "7. exit codes"
cd "$WORK"
set +e
$BIN draft nope.csv --json >/dev/null 2>&1; [ $? -eq 2 ] || { echo "   unreadable sample should exit 2"; exit 1; }
printf 'version: 1\n' > bad.yml; $BIN introspect bad.yml --json >/dev/null 2>&1; [ $? -eq 3 ] || { echo "   invalid pipeline should exit 3"; exit 1; }
set -e
cd "$ROOT"
echo "   ok"
echo "M3 verified"
