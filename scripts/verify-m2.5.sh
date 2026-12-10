#!/usr/bin/env bash
# M2.5 verify: the new formats and the field map driven from a plain
# shell with --json and exit codes alone. Run from anywhere; needs a built tree.
# Step 3 compares the golden files with the branch point on `main` (git merge-base), so
# it is meaningful on the milestone branch before it is merged.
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
for (const id of ["flr", "xml", "pdf"]) if (!ids.includes(id)) { console.error("missing", id); process.exit(1) }'
echo "   flr xml pdf"

echo "3. golden files that existed before this milestone are unchanged"
BASE="$(git merge-base HEAD main)"
OLD_GOLDEN="$(git ls-tree -r --name-only "$BASE" | grep -E '^packages/[^/]+/test/golden/.*\.json$')"
# shellcheck disable=SC2086
git diff --quiet "$BASE" -- $OLD_GOLDEN || { echo "   a golden file differs from $BASE"; git diff --stat "$BASE" -- $OLD_GOLDEN; exit 1; }
echo "   ok"

echo "4. fixtures"
mkdir -p "$WORK/data"
printf 'HDR             \nD 0001 000001250\nD 0002 000000300\nTRL             \n' > "$WORK/data/a.txt"   # every line is 16 characters
printf '<Orders><Order id="1"><Total>12.50</Total></Order><Order id="2"><Total>3.00</Total></Order></Orders>' > "$WORK/data/a.xml"
printf 'Order list\n\nDate;Product;Total;Reference\n01/02/2026;LAMP;12,50;R1\n02/02/2026;NOTEBOOK;3,00;\n' > "$WORK/data/a.csv"
node --input-type=module -e "
import { writeFileSync } from 'node:fs'
import { buildPdf } from '$TESTKIT'
const row = (y, d, t, a) => [{ x: 40, y, text: d }, { x: 100, y, text: t }, { x: 440, y, text: a }]
writeFileSync('$WORK/data/a.pdf', buildPdf([{ texts: [...row(100, 'Date', 'Description', 'Amount'), ...row(120, '01/02/2026', 'SHOP ONE', '12.50'), { x: 100, y: 132, text: 'LONDON' }, ...row(150, '02/02/2026', 'CAFE', '3.00')] }]))
"
pipeline() { # name, source block
  printf 'version: 1\npipeline: %s\nsource:\n%s\n' "$1" "$2" > "$WORK/$1.yml"
}
pipeline flr '  id: flr
  type: flr
  path: ./data/a.txt
  options:
    skipLines: 1
    skipFooterLines: 1
    include: { start: 1, length: 1, equals: D }
    columns:
      - { name: id, start: 3, length: 4 }
      - { name: amount, start: 8, length: 9 }
  fields: { amount: { type: decimal, impliedDecimals: 2 } }'
pipeline xml '  id: xml
  type: xml
  path: ./data/a.xml
  options: { records: Orders/Order }
  fields: { Total: { type: decimal } }
  fieldMap: { orderId: "@id", total: Total }'
pipeline pdf '  id: pdf
  type: pdf
  path: ./data/a.pdf
  options:
    header: { required: [Date, Description, Amount] }
    columns:
      - { name: Date, from: 30, to: 95 }
      - { name: Description, from: 95, to: 400 }
      - { name: Amount, from: 400, to: 520 }
    rowAnchor: Date
  fields: { Amount: { type: decimal } }'
# A title block above the header, Greek numbers, a negated value and an optional column
# that is empty on one row. No key is declared: the content hash is over the mapped record.
pipeline mapped '  id: mapped
  type: csv
  path: ./data/a.csv
  options: { delimiter: ";", header: { required: [Date, Total] } }
  fields:
    Date: { type: date, pattern: dd/MM/yyyy }
    Total: { type: decimal, locale: el, scale: 2 }
  fieldMap:
    orderDate: Date
    total: { negate: Total }
    product: Product
    reference: { from: Reference, optional: true }'
echo "   ok"

keys() { node -e '
const lines = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map((l) => JSON.parse(l))
console.log(lines.filter((l) => l.type === "row").map((l) => l.row.meta.idempotencyKey).join(","))' "$1"; }

cd "$WORK"
for name in flr xml pdf mapped; do
  echo "5. $name: extract twice, identical keys; a third run with the cursor reads nothing"
  $BIN extract "$name.yml" --out "$name-1.ndjson" --work-dir .portara --json >/dev/null
  $BIN extract "$name.yml" --out "$name-2.ndjson" --work-dir .portara --json >/dev/null
  [ "$(keys "$name-1.ndjson")" = "$(keys "$name-2.ndjson")" ] || { echo "   keys differ"; exit 1; }
  [ -n "$(keys "$name-1.ndjson")" ] || { echo "   no rows"; exit 1; }
  $BIN extract "$name.yml" --out "$name-3.ndjson" --work-dir .portara --cursor-file "$name-cursors.json" --json >/dev/null
  ROWS=$($BIN extract "$name.yml" --out "$name-4.ndjson" --work-dir .portara --cursor-file "$name-cursors.json" --json \
    | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).streams[0].rows)')
  [ "$ROWS" = "0" ] || { echo "   expected 0 rows on the cursor run, got $ROWS"; exit 1; }
  echo "   ok"
done
node -e '
const rows = require("fs").readFileSync("mapped-1.ndjson", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.type === "row").map((l) => l.row.payload)
const want = [{ orderDate: "2026-02-01", total: "-12.50", product: "LAMP", reference: "R1" }, { orderDate: "2026-02-02", total: "-3.00", product: "NOTEBOOK" }]
const pick = (p) => JSON.stringify(Object.entries(p).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
if (rows.length !== 2 || rows.some((p, i) => pick(p) !== pick(want[i]))) { console.error("   mapped rows are", JSON.stringify(rows)); process.exit(1) }'
echo "   mapped: the record holds only the mapped fields, typed and negated"

echo "6. detect proposes a block that extracts once the questions are answered, and prints no value"
# The proposal is used as detect gives it. The only answers a user would give here:
#   flr: which lines are not data (one header line, one trailer line) and which marker
#        starts a data line (D). The proposed column names c1, c2 are kept: renaming
#        them is cosmetic.
#   xml: none (the proposal has no questions).
#   pdf: none (the fixture has no page numbers or footer text; the date-pattern question
#        concerns a field the proposal does not type).
answers_flr='{"skipLines":1,"skipFooterLines":1,"include":{"start":1,"length":1,"equals":"D"}}'
for triple in a.txt:flr:"$answers_flr":2 a.xml:xml:'{}':2 a.pdf:pdf:'{}':2; do
  IFS=: read -r f want _ <<< "$triple"
  answers="${triple#*:*:}"; answers="${answers%:*}"; expect="${triple##*:}"
  OUT=$($BIN detect "data/$f" --json)
  echo "$OUT" | node -e '
const [want, name, answers] = process.argv.slice(1)
const r = JSON.parse(require("fs").readFileSync(0, "utf8"))
if (!r.ok || !r.config.options) process.exit(1)
if (r.config.type !== want) { console.error("   detected", r.config.type, "expected", want); process.exit(1) }
const source = { id: name, ...r.config }
source.options = { ...source.options, ...JSON.parse(answers) }
require("fs").writeFileSync(`proposal-${name}.yml`, JSON.stringify({ version: 1, pipeline: `proposal-${name}`, source }))' "$want" "$want" "$answers" \
    || { echo "   detect did not propose a $want block for $f"; exit 1; }
  for value in 000001250 12.50 SHOP LONDON; do
    if echo "$OUT" | grep -q "$value"; then echo "   detect printed a value ($value) for $f"; exit 1; fi
  done
  $BIN validate "proposal-$want.yml" --json >/dev/null || { echo "   the $want proposal does not validate"; exit 1; }
  ROWS=$($BIN extract "proposal-$want.yml" --out "proposal-$want.ndjson" --work-dir .portara --json \
    | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).streams[0].rows)')
  [ "$ROWS" = "$expect" ] || { echo "   the $want proposal extracted $ROWS rows, expected $expect"; exit 1; }
done
echo "   ok"

echo "7. the shipped examples extract twice with identical keys"
cd "$OLDPWD"
EX="$WORK/ex"
mkdir -p "$EX"
for e in csv-field-map flr-generic xml-generic pdf-generic; do cp "examples/$e.yml" "$EX/$e.yml"; done
(cd "$EX" && node --input-type=module -e "
import { mkdirSync, writeFileSync } from 'node:fs'
import { buildPdf } from '$TESTKIT'
for (const d of ['exports', 'in']) mkdirSync(d, { recursive: true })
// csv-field-map: title block, then the header the example names; Greek numbers
writeFileSync('exports/orders-1.csv', [
  'Orders export', '',
  'Order No;First;Last;St;Total;Debit;Credit;Town/City',
  'A100;Ann;Lee;A;12,50;;5,00;Athens',
  'A101;Bob;Ray;D;3,00;2,00;;Patras',
  'A102;Cy;Poe;X;7,25;1,00;;Volos',
].join('\\n') + '\\n')
// flr-generic: windows-1253, 53 characters per line, 0xE1 is a Greek alpha in that code page
const line = (m, id, name, amount) => (m + id.padStart(10, '0') + name.padEnd(30) + amount.padStart(12, '0')).padEnd(53)
writeFileSync('in/payments-1.txt', Buffer.from([
  'HDR'.padEnd(53), line('D', '1', 'Maria á', '1250'), line('D', '2', 'Nikos', '300'), 'TRL'.padEnd(53),
].join('\\n') + '\\n', 'latin1'))
// xml-generic: a record with two lines, a record with one (declared as a list)
writeFileSync('in/orders-1.xml', '<Orders><Order id=\"1\"><Date>2026-02-01</Date><Total>12.50</Total><Lines><Line><Sku>A</Sku></Line><Line><Sku>B</Sku></Line></Lines></Order><Order id=\"2\"><Date>2026-02-02</Date><Total>3.00</Total><Lines><Line><Sku>C</Sku></Line></Lines></Order></Orders>')
// pdf-generic: columns Date 40-95, Description 95-380, Amount 380-470; a page line and a closing line
const t = (x, y, text) => ({ x, y, text })
const row = (y, d, text, a) => [t(42, y, d), t(100, y, text), t(390, y, a)]
writeFileSync('in/statement-1.pdf', buildPdf([{ texts: [
  ...row(100, 'Date', 'Description', 'Amount'),
  ...row(120, '01/02/2026', 'SHOP ONE', '12.50'),
  t(100, 132, 'Page 1 of 1'),
  ...row(150, '02/02/2026', 'CAFE', '3.00'),
  t(100, 180, 'Closing balance 15.50'),
] }]))
")
cd "$EX"
for e in csv-field-map flr-generic xml-generic pdf-generic; do
  $BIN extract "$e.yml" --out "$e-1.ndjson" --work-dir .portara --json >/dev/null
  $BIN extract "$e.yml" --out "$e-2.ndjson" --work-dir .portara --json >/dev/null
  [ -n "$(keys "$e-1.ndjson")" ] || { echo "   $e: no rows"; exit 1; }
  [ "$(keys "$e-1.ndjson")" = "$(keys "$e-2.ndjson")" ] || { echo "   $e: keys differ"; exit 1; }
  echo "   $e: $(keys "$e-1.ndjson" | tr ',' '\n' | wc -l | tr -d ' ') rows"
done
echo "   ok"

echo "M2.5 verify: all checks passed"
