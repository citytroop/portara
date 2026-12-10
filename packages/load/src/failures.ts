import {
  ERROR_CODES,
  errorCode,
  type DestinationConnector,
  type JsonValue,
  type RowEnvelope,
  type RowFailure,
  type WriteDisposition,
} from '@portara-io/core'

/**
 * The fields of a `DestinationWriteError`, read structurally: a plugin bundles
 * its own copy of `@portara-io/core`, so `instanceof` cannot recognise its errors.
 */
interface RowWriteError {
  message: string
  scope?: unknown
  errorClass?: unknown
  detail?: JsonValue
}

export function toRowFailure(row: RowEnvelope, err: RowWriteError): RowFailure {
  return {
    row,
    stepId: 'load',
    errorClass: err.errorClass === 'retryable' ? 'retryable' : 'terminal',
    message: err.message,
    ...(err.detail === undefined ? {} : { detail: err.detail }),
  }
}

/**
 * Write a batch; on a row-scope refusal split it in half and retry each half,
 * so one poison row costs O(log n) extra writes and never halts the batch.
 * Run-scope errors (and anything unexpected) propagate.
 */
export async function writeWithBisection(
  dest: DestinationConnector,
  stream: string,
  rows: RowEnvelope[],
  disposition: WriteDisposition,
): Promise<{ written: number; failures: RowFailure[] }> {
  if (rows.length === 0) return { written: 0, failures: [] }
  try {
    const res = await dest.writeBatch(stream, rows, disposition)
    return { written: res.written, failures: res.failed }
  } catch (err) {
    if (errorCode(err) !== ERROR_CODES.destinationWrite) throw err
    const writeErr = err as RowWriteError
    if (writeErr.scope !== 'row') throw err
    const [only] = rows
    if (only && rows.length === 1) return { written: 0, failures: [toRowFailure(only, writeErr)] }
    const mid = Math.ceil(rows.length / 2)
    const a = await writeWithBisection(dest, stream, rows.slice(0, mid), disposition)
    const b = await writeWithBisection(dest, stream, rows.slice(mid), disposition)
    return { written: a.written + b.written, failures: [...a.failures, ...b.failures] }
  }
}
