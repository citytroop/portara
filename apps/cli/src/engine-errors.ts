import type { ValidationIssue } from '@portara-io/core'

import { EXIT } from './exit-codes.js'

export interface EngineFailure {
  code: number
  issue: ValidationIssue
  /** How to fix it, when the engine says (an `AuthRequiredError` always does). */
  instructions?: string
}

/**
 * Engine failures, mapped to an exit code and a reportable issue. Errors are
 * matched by `name`, not by class: the CLI must classify what any engine throws,
 * not only the engines it happens to bundle.
 */
export function classifyEngineError(err: unknown): EngineFailure {
  const e = err as { name?: string; message?: string; instructions?: string }
  const message = e.message ?? String(err)
  const issue = (keyword: string): ValidationIssue => ({ path: '', message, keyword })
  switch (e.name) {
    case 'AuthRequiredError':
      return {
        code: EXIT.AUTH,
        issue: issue('auth'),
        instructions: e.instructions ?? 'Run: portara auth <pipeline.yml>',
      }
    // Both mean "this run cannot legitimately call the API right now": the daily
    // budget is spent, or replay mode found nothing cached. Neither is a bug.
    case 'BudgetExhaustedError':
      return { code: EXIT.USAGE, issue: issue('budget') }
    case 'ReplayMissError':
      return { code: EXIT.USAGE, issue: issue('replay') }
    case 'ConfigError':
      return { code: EXIT.INVALID, issue: issue('config') }
    case 'HttpError':
      return { code: EXIT.ERROR, issue: issue('http') }
    // Extraction failures include a file engine's unparseable row (onError:
    // fail) and too many rejected rows, and a sql source's failed read.
    case 'ExtractionError':
    case 'SqlSourceReadError':
    case 'PaginationError':
    case 'FileParseError':
    case 'RejectLimitError':
      return { code: EXIT.ERROR, issue: issue('extraction') }
    // No file matches, or one cannot be read: the caller's path, not a bug.
    case 'FileAccessError':
      return { code: EXIT.USAGE, issue: issue('io') }
    default:
      return { code: EXIT.ERROR, issue: issue('error') }
  }
}
