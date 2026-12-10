import type { RowEnvelope, RowFailure } from '@portara-io/core'

/** A terminal, value-free failure of one row at one step. */
export const terminalFailure = (row: RowEnvelope, stepId: string, message: string): RowFailure => ({
  row,
  stepId,
  errorClass: 'terminal',
  message,
})
