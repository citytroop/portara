// Use case: check whether a connected record exists in another table, and fill
// fields from it.
//
// Each order's customer is matched against a snapshot of the `customers`
// table, by customer code first and by name second. A match sets customerId
// and fills `category` when the record has none; no match sets customerKnown
// false, or fails the record when REQUIRE_MATCH is on.
//
// The record carries its customer as an object, `customer: { code, name }`;
// either part may be absent. A recipe builds it in a `derive` step, for example
// `customer: '{ code: customerCode, name: customerName }'`.
//
// The snapshot is `tables/customers.tsv`, next to the recipe: a tab-separated
// file with a header line and the four columns id, code, name and
// default_category, for example
//   id	code	name	default_category
//   7	C-0007	Acme Ltd	wholesale
// The scheduled script writes it just before the transform runs:
//   mysql --batch --raw -e 'SELECT id, code, name, default_category FROM customers' "$DB" > tables/customers.tsv
// A transform script must never open a database connection itself: the run has
// to give the same output for the same input, and a live query breaks that.
// The file is read once, when the recipe is compiled.
import { readFileSync } from 'node:fs'

const SNAPSHOT = new URL('../tables/customers.tsv', import.meta.url)
const REQUIRE_MATCH = false // true: an unknown customer fails the record (retryable)

const lines = readFileSync(SNAPSHOT, 'utf8')
  .split('\n')
  .filter((line) => line !== '')
const columns = lines[0].split('\t')
const byCode = new Map()
const byName = new Map()
for (const line of lines.slice(1)) {
  const values = line.split('\t')
  const record = Object.fromEntries(columns.map((name, i) => [name, values[i] ?? '']))
  if (record.code !== '') byCode.set(record.code.replace(/\s+/g, '').toUpperCase(), record)
  if (record.name !== '') byName.set(record.name.trim().toLowerCase(), record)
}

/** The customers row for this order's customer, or undefined. */
function find(customer) {
  if (customer === null || customer === undefined) return undefined
  const { code, name } = customer
  if (typeof code === 'string') {
    const hit = byCode.get(code.replace(/\s+/g, '').toUpperCase())
    if (hit !== undefined) return hit
  }
  if (typeof name === 'string') return byName.get(name.trim().toLowerCase())
  return undefined
}

export async function apply(rows) {
  const ok = []
  const failed = []
  for (const row of rows) {
    const match = find(row.payload.customer)
    if (match === undefined) {
      if (REQUIRE_MATCH) {
        failed.push({
          row,
          errorClass: 'retryable', // add the customer, run again, it passes
          message: 'customer is not in the customers table',
        })
        continue
      }
      ok.push({ ...row, payload: { ...row.payload, customerKnown: false } })
      continue
    }
    ok.push({
      ...row,
      payload: {
        ...row.payload,
        customerKnown: true,
        customerId: Number(match.id),
        // Fill the category from the table, without overwriting one already set
        category: row.payload.category ?? (match.default_category || null),
      },
    })
  }
  return { ok, failed }
}
