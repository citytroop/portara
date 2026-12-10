// Use case: put a free-text column into one agreed shape before it is loaded.
//
// Used by `examples/csv-to-postgres.yml`. A CRM export writes phone numbers
// however the person typing them felt that day: "0030 210 1234567",
// "(210) 123-4567", "+30.210.123.4567", "tel 2101234567". The loaded table
// should hold one shape, so a later lookup by phone number actually matches.
//
// Rules, deliberately narrow:
//   - keep a leading "+", drop every other non-digit;
//   - a number that already starts "00" becomes "+";
//   - a bare national number is left alone, with `phoneIsLocal: true`, because
//     guessing a country code from a CSV is exactly the kind of guess that
//     quietly corrupts data;
//   - too few digits to be a phone number fails the record.
//
// The value stays text. A phone number is an identifier, not a quantity, and a
// leading zero matters.

/** Digits of `text`, with a leading "+" kept and "00" read as "+". */
function digits(text) {
  const trimmed = text.trim()
  const plus = trimmed.startsWith('+')
  const bare = trimmed.replace(/\D/g, '')
  if (plus) return { international: true, number: bare }
  if (bare.startsWith('00')) return { international: true, number: bare.slice(2) }
  return { international: false, number: bare }
}

// Short enough that it cannot be a telephone number at all. Deliberately
// generous: national numbering plans vary and this step is not a validator.
const MIN_DIGITS = 7

export async function apply(rows, ctx) {
  const ok = []
  const failed = []
  let localCount = 0
  for (const row of rows) {
    const raw = row.payload.phone
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      // An absent phone number is normal, not a failure.
      ok.push({ ...row, payload: { ...row.payload, phone: null, phoneIsLocal: null } })
      continue
    }
    const { international, number } = digits(String(raw))
    if (number.length < MIN_DIGITS) {
      failed.push({
        row,
        errorClass: 'terminal', // a person must look at the source record
        message: `phone has only ${number.length} digits, fewer than ${MIN_DIGITS}`,
      })
      continue
    }
    if (!international) localCount += 1
    ok.push({
      ...row,
      payload: {
        ...row.payload,
        phone: international ? `+${number}` : number,
        phoneIsLocal: !international,
      },
    })
  }
  if (localCount > 0) {
    // Counts only, never a value: a log is not the place for customer data.
    ctx.logger.info('phone numbers without a country code', { rows: localCount })
  }
  return { ok, failed }
}
