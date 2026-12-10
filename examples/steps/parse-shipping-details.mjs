// Use case: take apart a packed text field that the field map's operations
// cannot express.
//
// `details` holds slash-separated parts in any order, for example
// "BOXES 2 / TRACK 99888 / KG 1.250". Each known part becomes its own field.
// A part the parser does not know fails the record, so a changed export format
// is noticed instead of being quietly half-read.
//
// Counts and weights stay text, exactly as written, so no decimal is lost to a
// floating-point number; cast them in a later `map` step if you need numbers.
const BOXES = /^BOXES (\d+)$/
const TRACKING = /^TRACK (\d+)$/
const WEIGHT = /^KG (\d+(?:\.\d+)?)$/

/** The fields of one details string, or undefined when a part is unknown. */
function parse(text) {
  const out = {}
  for (const part of text.split('/')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const boxes = BOXES.exec(trimmed)
    const tracking = TRACKING.exec(trimmed)
    const weight = WEIGHT.exec(trimmed)
    if (boxes !== null) out.boxes = boxes[1]
    else if (tracking !== null) out.trackingNumber = tracking[1]
    else if (weight !== null) out.weightKg = weight[1]
    else return undefined
  }
  return Object.keys(out).length === 0 ? undefined : out
}

export async function apply(rows) {
  const ok = []
  const failed = []
  for (const row of rows) {
    const details = row.payload.details
    if (typeof details !== 'string' || details.trim() === '') {
      // Nothing to parse is not an error here: the other fields are still good.
      ok.push({
        ...row,
        payload: { ...row.payload, boxes: null, trackingNumber: null, weightKg: null },
      })
      continue
    }
    const parsed = parse(details)
    if (parsed === undefined) {
      failed.push({
        row,
        errorClass: 'terminal', // the export format changed: a person must look
        message: 'details field has a part the parser does not know',
      })
      continue
    }
    ok.push({
      ...row,
      payload: {
        boxes: null,
        trackingNumber: null,
        weightKg: null,
        ...row.payload,
        ...parsed,
      },
    })
  }
  return { ok, failed }
}
