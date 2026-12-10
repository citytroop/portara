/**
 * Stable exit codes — the contract external orchestrators (cron, n8n, Kestra,
 * GitHub Actions) branch on. Never renumber.
 */
export const EXIT = {
  /** Success. */
  OK: 0,
  /** Unexpected error (bug, I/O failure mid-run). */
  ERROR: 1,
  /** Usage or environment problem: bad arguments, unreadable file. */
  USAGE: 2,
  /** Input was read but is invalid (schema/env errors) — fix the config and retry. */
  INVALID: 3,
  /** Consent/credentials missing or expired — run `portara auth`. */
  AUTH: 4,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]
