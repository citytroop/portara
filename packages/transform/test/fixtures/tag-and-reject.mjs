// Deterministic script-step fixture: tags every row, rejects rows with no (or unknown) merchant,
// drops repeats of the same merchant + amount. Works on raw (Merchant/Amount) and mapped (merchant/amount) rows.
export async function apply(rows) {
  const ok = []
  const failed = []
  const seen = new Set()
  for (const r of rows) {
    const merchant = r.payload.merchant ?? r.payload.Merchant
    if (merchant === undefined || merchant === 'UNKNOWN') {
      failed.push({
        row: r,
        stepId: 'script',
        errorClass: 'terminal',
        message: 'merchant is missing',
      })
      continue
    }
    const sig = `${merchant}|${r.payload.amount ?? r.payload.Amount}`
    if (seen.has(sig)) continue
    seen.add(sig)
    ok.push({ ...r, payload: { ...r.payload, scripted: true } })
  }
  return { ok, failed }
}
