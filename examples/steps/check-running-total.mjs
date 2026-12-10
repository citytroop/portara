// Use case: compare each record with its neighbours, which no single-record
// step can do.
//
// Walks the batch in order, per currency, and checks that each running total
// equals the one before it plus the amount. The result is recorded on the
// record (runningTotalOk, runningTotalGap) rather than failing it, so that one
// odd total does not throw away a whole export; add a `filter` or `rules` step
// after this one to act on the flag.
//
// Arithmetic is in whole cents, never in floating-point numbers, so 0.1 + 0.2
// cannot produce a false gap. Reads the fields `amount`, `runningTotal` and
// `currency`, the first two as decimal text ("-12.50"), which is what a `map`
// step with `cast: decimal` writes.
//
// Scope: a script sees one batch at a time, so the first record of each batch
// has no predecessor and is flagged null, not false.

/** A decimal string as whole cents, or undefined when it is not one. */
function cents(text) {
  if (typeof text !== 'string') return undefined
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (m === null) return undefined
  const whole = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'))
  return m[1] === '-' ? -whole : whole
}

/** Whole cents back to a decimal string with two places. */
function decimal(value) {
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  return `${sign}${String(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`
}

export async function apply(rows) {
  const previous = new Map()
  const ok = rows.map((row) => {
    const currency = row.payload.currency ?? ''
    const total = cents(row.payload.runningTotal)
    const amount = cents(row.payload.amount)
    const before = previous.get(currency)
    if (total !== undefined) previous.set(currency, total)
    if (before === undefined || total === undefined || amount === undefined) {
      return { ...row, payload: { ...row.payload, runningTotalOk: null, runningTotalGap: null } }
    }
    const gap = total - (before + amount)
    return {
      ...row,
      payload: {
        ...row.payload,
        runningTotalOk: gap === 0,
        runningTotalGap: gap === 0 ? null : decimal(gap),
      },
    }
  })
  return { ok, failed: [] }
}
