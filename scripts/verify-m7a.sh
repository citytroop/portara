#!/usr/bin/env bash
# M7a verify: extract -> transform with the llm-classify step, using the fixture provider
# (PORTARA_LLM_FIXTURE replaces the model with recorded answers). Proves: rules place what
# they can, the model sees only the rest, a rerun costs zero calls and is byte-identical,
# three seeded bad answers leave their rows in the clean file marked unclassified (never
# dropped, never failed), open mode writes categories.discovered.yml, and the exit codes.
# Run from anywhere; needs pnpm. No Docker, no API key, no network.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BIN="node $ROOT/apps/cli/dist/bin.js"
EXAMPLE="$ROOT/examples/transform-classify.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail() { echo "   $*"; exit 1; }
unset ANTHROPIC_API_KEY
unset PORTARA_LLM_FIXTURE

echo "0. build"
pnpm build >/dev/null

echo "1. synthesize 30 support tickets, a recipe whose rules catch only the invoice tickets, and the recorded answers"
mkdir -p "$WORK/tickets" "$WORK/open" && cd "$WORK"
cp -R "$ROOT/examples/classify" classify
{
  printf 'Opened,Ticket,Subject\n'
  for i in $(seq 1 30); do
    case $((i % 6)) in
      0) m="INVOICE shows the wrong total" ;;
      1) m="Cannot sign in" ;;
      2) m="Please add a dark theme" ;;
      3) m="Where is my parcel" ;;
      4) m="It does not work" ;;
      *) m="Hello" ;;
    esac
    printf '2026-04-%02d,%d,%s\n' "$((i % 28 + 1))" "$((5000 + i))" "$m"
  done
} > tickets/april.csv
[ "$(wc -l < tickets/april.csv)" -eq 31 ] || fail "expected header + 30 rows"
# The example's two rules (invoice, password) are replaced by one that catches only the invoice tickets.
node -e '
const fs=require("fs");
const t=fs.readFileSync(process.argv[1],"utf8");
const re=/  - rules:\n[\s\S]*?(?=  # Rows still)/;
if(!re.test(t)) process.exit(1);
fs.writeFileSync("p.yml",t.replace(re,
"  - rules:\n    - when: \"subject|lower|contains(\x27invoice\x27)\"\n      set: { category: Billing, categoryGroup: Account, categoryMethod: rule }\n"));
' "$EXAMPLE" || fail "could not build the recipe from the example"
UNCLASSIFIED=$(grep -c -E 'Where is my parcel|It does not work|Hello' tickets/april.csv)
[ "$UNCLASSIFIED" -eq 15 ] || fail "expected 15 rows for the three seeded subjects, got $UNCLASSIFIED"
node -e '
const ok=(group,category,detail,confidence,note)=>({categoryGroup:group,category,categoryDetail:detail,confidence,note,flags:[]});
const a=(m,answer)=>({match:{subject:m},answer});
require("fs").writeFileSync("answers.json",JSON.stringify({answers:[
  a("Cannot sign in",ok("Account","Access","Locked out",0.93,"a sign-in problem")),
  a("Please add a dark theme",ok("Product","Feature request",null,0.9,"asks for something new")),
  // seeded bad answers: the first names a category that is not in the taxonomy,
  // the second is below minConfidence (0.7), the third fails the 0..1 shape check
  a("Where is my parcel",ok("Account","Shipping",null,0.95,"a delivery question")),
  a("It does not work",ok("Product","Bug report",null,0.3,"too vague, unsure")),
  a("Hello",ok("Product","Feature request",null,1.7,"cannot tell")),
]},null,2));'
echo "   30 rows: 5 invoice (rule), 5 sign-in, 5 dark theme, 5 parcel, 5 does-not-work, 5 hello"
echo "   $UNCLASSIFIED rows carry a seeded bad answer; ANTHROPIC_API_KEY and PORTARA_LLM_FIXTURE are unset"

echo "2. extract"
$BIN extract p.yml --out rows.ndjson --json > ex.json
node -e '
const fs=require("fs");
const n=fs.readFileSync("rows.ndjson","utf8").trim().split("\n").map(JSON.parse).filter(r=>r.type==="row").length;
if(n!==30) process.exit(1)' || fail "extract did not produce 30 rows"
echo "   rows.ndjson holds 30 rows"

echo "3. transform with the fixture provider: seeded bad answers stay in the clean file, marked unclassified"
PORTARA_LLM_FIXTURE="$WORK/answers.json" $BIN transform p.yml --in rows.ndjson --out clean1.ndjson --work-dir .portara --json > rep1.json
node -e '
const fs=require("fs");
const r=JSON.parse(fs.readFileSync("rep1.json","utf8"));
const want=Number(process.argv[1]);
const lines=f=>fs.readFileSync(f,"utf8").trim().split("\n").filter(Boolean).map(l=>JSON.parse(l));
const bad=[];
const x=r.rows, l=r.llm;
if(!r.ok) bad.push("report not ok");
if(!l) bad.push("no llm section in the report");
else {
  if(!(l.calls>0)) bad.push("llm.calls should be > 0, got "+l.calls);
  if(l.cacheHits!==0) bad.push("llm.cacheHits should be 0, got "+l.cacheHits);
  if(l.unclassified!==want) bad.push("llm.unclassified should be "+want+", got "+l.unclassified);
}
if(x.failed!==0) bad.push("rows.failed should be 0, got "+x.failed);
if(x.ok!==x.read) bad.push("rows.ok "+x.ok+" != rows.read "+x.read);
if(x.read!==30) bad.push("rows.read should be 30, got "+x.read);
const rows=lines("clean1.ndjson").filter(l=>l.type==="row").map(l=>l.row.payload);
if(rows.length!==30) bad.push("clean file should hold 30 rows, got "+rows.length);
const un=rows.filter(p=>p.categoryMethod==="unclassified");
if(un.length!==want) bad.push("clean file should hold "+want+" unclassified rows, got "+un.length);
for(const p of un){
  if(p.category!==null||p.categoryGroup!==null||p.categoryDetail!==null||p.categoryConfidence!==null) bad.push("unclassified row keeps a category: "+JSON.stringify(p));
  if(!Array.isArray(p.flags)||!p.flags.includes("needs-review")) bad.push("unclassified row lacks needs-review: "+p.subject);
}
const note=d=>[...new Set(un.filter(p=>p.subject===d).map(p=>p.categoryNote))];
const expect=[["Where is my parcel",/not under|not in the taxonomy/],["It does not work",/low confidence/],["Hello",/between 0 and 1/]];
for(const [d,re] of expect){
  const ns=note(d);
  if(ns.length===0||!ns.every(n=>re.test(n))) bad.push("note for "+d+" should match "+re+", got "+JSON.stringify(ns));
}
const ok=rows.filter(p=>p.categoryMethod!=="unclassified");
if(ok.some(p=>p.category==null)) bad.push("a classified row has no category");
if(ok.filter(p=>p.categoryMethod==="rule").length!==5) bad.push("expected 5 rule-placed rows");
if(!ok.some(p=>p.subject==="Cannot sign in"&&p.category==="Access"&&p.categoryDetail==="Locked out")) bad.push("the sign-in ticket was not classified by the model");
const failed=fs.existsSync("clean1.failed.ndjson")?lines("clean1.failed.ndjson").filter(l=>l.failure):[];
if(failed.length!==0) bad.push("failed file should be empty, holds "+failed.length);
if(bad.length){console.error("   "+bad.join("\n   "));process.exit(1)}
console.log("   calls="+l.calls+" sent="+l.sent+" cacheHits=0 unclassified="+l.unclassified+"; read 30 = ok 30, failed 0");
console.log("   notes: "+un.map(p=>p.categoryNote).filter((n,i,a)=>a.indexOf(n)===i).join(" | "));' "$UNCLASSIFIED" \
  || fail "run 1 assertions failed"

echo "4. rerun: zero model calls, answers from the cache, byte-identical output"
PORTARA_LLM_FIXTURE="$WORK/answers.json" $BIN transform p.yml --in rows.ndjson --out clean2.ndjson --work-dir .portara --json > rep2.json
cmp clean1.ndjson clean2.ndjson || fail "clean files differ between run 1 and run 2"
node -e '
const fs=require("fs");
const a=JSON.parse(fs.readFileSync("rep1.json","utf8")).llm, b=JSON.parse(fs.readFileSync("rep2.json","utf8")).llm;
const bad=[];
if(b.calls!==0) bad.push("rerun llm.calls should be 0, got "+b.calls);
if(b.cacheHits!==a.sent) bad.push("rerun cacheHits "+b.cacheHits+" should equal run 1 sent "+a.sent);
if(b.unclassified!==a.unclassified) bad.push("rerun unclassified "+b.unclassified+" should equal "+a.unclassified);
if(bad.length){console.error("   "+bad.join("\n   "));process.exit(1)}
console.log("   calls=0 cacheHits="+b.cacheHits+" (= run 1 sent) unclassified="+b.unclassified+"; clean files identical");' \
  || fail "run 2 assertions failed"

echo "5. open mode: no taxonomy, the model proposes names, categories.discovered.yml is written"
cp -R classify open/classify
sed '/taxonomy:/d' p.yml > open/p.yml
grep -q 'taxonomy:' open/p.yml && fail "the open-mode recipe still names a taxonomy"
PORTARA_LLM_FIXTURE="$WORK/answers.json" $BIN transform open/p.yml --in rows.ndjson --out open/clean.ndjson --work-dir "$WORK/open-work" --json > rep-open.json
[ -f open/categories.discovered.yml ] || fail "categories.discovered.yml was not written next to the recipe"
[ ! -e "$ROOT/examples/categories.discovered.yml" ] || fail "discovered file leaked into examples/"
sed 's#send: \[#taxonomy: ./categories.discovered.yml\n      send: [#' open/p.yml > open/closed.yml
grep -q 'taxonomy: ./categories.discovered.yml' open/closed.yml || fail "could not reference the discovered file"
$BIN validate open/closed.yml --json >/dev/null || fail "validate rejects the recipe that references the discovered file"
# validate is a shape check and never reads the taxonomy file; the transform parses it.
set +e
PORTARA_LLM_FIXTURE="$WORK/answers.json" $BIN transform open/closed.yml --in rows.ndjson --out open/closed.ndjson --work-dir "$WORK/closed-work" --json > rep-closed.json 2>closed.err
code=$?
set -e
[ "$code" -eq 0 ] || fail "transform over the discovered file as taxonomy should exit 0, got $code: $(head -c 300 closed.err)"
node -e '
const r=JSON.parse(require("fs").readFileSync("rep-closed.json","utf8"));
if(!r.llm){console.error("   no llm section in the closed-taxonomy report");process.exit(1)}
if("discovered" in r.llm){console.error("   llm.discovered should be absent once the list is closed");process.exit(1)}' \
  || fail "closed-taxonomy run assertions failed"
node -e '
const l=JSON.parse(require("fs").readFileSync("rep-open.json","utf8")).llm;
if(!l||!Array.isArray(l.discovered)||l.discovered.length===0){console.error("   llm.discovered is not a non-empty list: "+JSON.stringify(l&&l.discovered));process.exit(1)}
console.log("   llm.discovered lists "+l.discovered.length+" names")' || fail "open-mode report has no discovered names"
echo "   categories.discovered.yml exists beside the recipe; the discovered file parses as a closed taxonomy: transform over it exits 0 and reports no discovered names"

echo "6. exit codes: a forbidden send field exits 3, no key and no fixture exits 4"
# `raw` is on the deny list (FORBIDDEN_SEND_SEGMENTS in packages/transform/src/compile.ts).
sed 's/send: \[subject,/send: [raw, subject,/' p.yml > bad-send.yml
grep -q 'send: \[raw' bad-send.yml || fail "could not build the send: [raw] recipe"
set +e
$BIN validate bad-send.yml --json >/dev/null 2>&1; code=$?
set -e
[ "$code" -eq 3 ] || fail "send with raw should exit 3, got $code"
echo "   validate with send including raw: exit 3"
set +e
env -u PORTARA_LLM_FIXTURE -u ANTHROPIC_API_KEY $BIN transform p.yml --in rows.ndjson --out nokey.ndjson --work-dir "$WORK/nokey-work" --json >/dev/null 2>&1; code=$?
set -e
[ "$code" -eq 4 ] || fail "transform without a key or fixture should exit 4, got $code"
echo "   transform with no key and no fixture: exit 4"

echo "verify-m7a: ok"
