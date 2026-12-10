#!/usr/bin/env bash
# M2 verify: the file engine driven from a plain shell with --json and exit codes
# alone (parent spec, "Engine autonomy proof"). Run from anywhere; needs a built tree.
set -euo pipefail
cd "$(dirname "$0")/.."
BIN="node $(pwd)/apps/cli/dist/bin.js"
TESTKIT="$(pwd)/packages/testkit/dist/index.js"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "1. build + checks"
pnpm build >/dev/null && pnpm typecheck >/dev/null && pnpm lint >/dev/null && pnpm test >/dev/null

echo "2. connectors registered"
$BIN connectors list --json | node -e '
const ids = JSON.parse(require("fs").readFileSync(0, "utf8")).map((m) => m.id)
for (const id of ["csv", "xlsx", "json"]) if (!ids.includes(id)) { console.error("missing", id); process.exit(1) }'
echo "   csv xlsx json"

echo "3. synthetic order workbooks (two overlapping exports, a title block above the header)"
mkdir -p "$WORK/exports"
node --input-type=module -e "
import { writeFileSync } from 'node:fs'
import { buildXlsx } from '$TESTKIT'
const H = ['Date','Product','Customer','Total','Town/City','Country','Reference','Category']
const row = (d, product, total, ref) => [d, product, 'A NAME', total, 'LONDON', 'UNITED KINGDOM', ref, 'Retail']
const wb = (period, rows) => buildXlsx({ sheets: [{ name: 'Sheet1', rows: [['Order export', period], ['Prepared for',''], ['A NAME',''], ['',''], ['',''], ['',''], H, ...rows], padRowsTo: 1000, padColumnsTo: 26, noDimension: true }] })
writeFileSync('$WORK/exports/2025-01.xlsx', wb('Dec 06, 2024 to Jan 05, 2025', [row('05/01/2025','DESK LAMP',12.3,'OR1'), row('04/01/2025','NOTEBOOK',3.5,'OR2'), row('03/01/2025','RETURN - DESK LAMP',-100,'OR3')]))
writeFileSync('$WORK/exports/2025-02.xlsx', wb('Jan 06, 2025 to Feb 05, 2025', [row('10/01/2025','DESK LAMP',5,'OR4'), row('05/01/2025','DESK LAMP',12.3,'OR1')]))
"
cat > "$WORK/p.yml" <<YML
version: 1
pipeline: orders-verify
source:
  id: orders
  type: xlsx
  path: ./exports/*.xlsx
  options:
    header: { required: [Date, Total, Reference] }
  fields:
    Date: { type: date, pattern: dd/MM/yyyy }
    Total: { type: decimal, scale: 2 }
  fieldMap:
    orderDate: Date
    product: Product
    total: Total
    reference: Reference
key: { fields: [reference] }
YML
echo "   ok"

echo "4. identical keys on two full reads; overlap deduplicates"
(cd "$WORK" && $BIN extract p.yml --out run1.ndjson --json >/dev/null && $BIN extract p.yml --out run2.ndjson --json >/dev/null)
node -e '
const fs = require("fs")
const keys = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map(JSON.parse).filter((r) => r.type === "row").map((r) => r.row.meta.idempotencyKey)
const a = keys(process.argv[1]), b = keys(process.argv[2])
if (a.join() !== b.join()) throw new Error("keys differ between runs")
if (a.length !== 5) throw new Error("expected 5 rows, got " + a.length)
if (new Set(a).size !== 4) throw new Error("expected 4 distinct keys (one overlap), got " + new Set(a).size)
console.log("   5 rows, 4 distinct keys, identical twice")' "$WORK/run1.ndjson" "$WORK/run2.ndjson"

echo "5. resume reads zero rows and keeps the watermark"
(cd "$WORK" && $BIN extract p.yml --out run3.ndjson --cursor-file cursors.json --json >/dev/null && $BIN extract p.yml --out run4.ndjson --cursor-file cursors.json --json | node -e '
const r = JSON.parse(require("fs").readFileSync(0, "utf8"))
if (r.streams[0].rows !== 0) throw new Error("expected 0 rows, got " + r.streams[0].rows)
if (r.streams[0].cursor.value.length !== 2) throw new Error("watermark lost")')
echo "   ok"

echo "6. a modified file is re-read alone"
node --input-type=module -e "
import { writeFileSync } from 'node:fs'
import { buildXlsx } from '$TESTKIT'
const H = ['Date','Product','Total','Reference']
writeFileSync('$WORK/exports/2025-02.xlsx', buildXlsx({ sheets: [{ name: 'Sheet1', rows: [['Order export','x'],['',''],['',''],['',''],['',''],['',''], H, ['10/01/2025','DESK LAMP',5,'OR4'], ['11/01/2025','BOOKEND',9,'OR5']] }] }))
"
(cd "$WORK" && $BIN extract p.yml --out run5.ndjson --cursor-file cursors.json --json | node -e '
const r = JSON.parse(require("fs").readFileSync(0, "utf8"))
if (r.files.read !== 1 || r.files.skipped !== 1) throw new Error(JSON.stringify(r.files))
if (r.streams[0].rows !== 2) throw new Error("expected the 2 rows of the changed file, got " + r.streams[0].rows)')
echo "   ok"

echo "7. detect proposes a config for a csv"
printf 'id;amount;when\n1;1.50;2025-01-05\n2;2.25;2025-01-06\n' > "$WORK/c.csv"
(cd "$WORK" && $BIN detect c.csv --json | node -e '
const r = JSON.parse(require("fs").readFileSync(0, "utf8"))
if (!r.ok || r.config.options.delimiter !== ";" || !r.config.key) throw new Error("detect failed: " + JSON.stringify(r))')
echo "   ok"

echo "8. exit codes: no file → 2, bad row → 1, --cache on a file engine → 2"
expect_exit() { # expect_exit <code> <args…>: run the CLI in $WORK and compare its exit code
  local want=$1; shift
  local got=0
  (cd "$WORK" && $BIN "$@" >/dev/null 2>&1) || got=$?
  [ "$got" -eq "$want" ] || { echo "   expected exit $want, got $got for: $*"; exit 1; }
}
printf 'version: 1\npipeline: x\nsource: { id: s, type: csv, path: ./nothing/*.csv }\n' > "$WORK/none.yml"
printf 'id\nx\n' > "$WORK/bad.csv"
printf 'version: 1\npipeline: x\nsource: { id: s, type: csv, path: ./bad.csv, fields: { id: { type: integer } } }\n' > "$WORK/bad.yml"
expect_exit 2 extract none.yml --out o.ndjson --json
expect_exit 1 extract bad.yml --out o.ndjson --json
expect_exit 2 extract bad.yml --out o.ndjson --cache replay --json
echo "   ok"

echo "9. 1M-row memory ceilings"
PORTARA_PERF=1 pnpm --filter @portara-io/connector-files exec vitest run test/perf.test.ts >"$WORK/perf.log" 2>&1 || { tail -20 "$WORK/perf.log"; echo "   perf FAILED"; exit 1; }
echo "   ok"

echo "M2 verify: all green"
