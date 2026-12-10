/**
 * Run state machine (data only in M0; the executor arrives with the binder, M4).
 *
 * pending → extracting → staged → normalizing → loading → reconciling → done | done_with_exceptions
 * any non-terminal state → failed; failed resumes at extracting / normalizing / loading
 * when the config hash matches (`--from normalize` re-runs mappings without re-extracting).
 */
export type RunState =
  | 'pending'
  | 'extracting'
  | 'staged'
  | 'normalizing'
  | 'loading'
  | 'reconciling'
  | 'done'
  | 'done_with_exceptions'
  | 'failed'

export type RunKind = 'normal' | 'sync' | 'retry' | 'dry_run'

export const RUN_STATES: readonly RunState[] = [
  'pending',
  'extracting',
  'staged',
  'normalizing',
  'loading',
  'reconciling',
  'done',
  'done_with_exceptions',
  'failed',
]

export const RUN_KINDS: readonly RunKind[] = ['normal', 'sync', 'retry', 'dry_run']

export const TERMINAL_RUN_STATES: readonly RunState[] = ['done', 'done_with_exceptions']

export const RUN_TRANSITIONS: Readonly<Record<RunState, readonly RunState[]>> = {
  pending: ['extracting', 'failed'],
  extracting: ['staged', 'failed'],
  staged: ['normalizing', 'failed'],
  normalizing: ['loading', 'failed'],
  loading: ['reconciling', 'failed'],
  reconciling: ['done', 'done_with_exceptions', 'failed'],
  done: [],
  done_with_exceptions: [],
  failed: ['extracting', 'normalizing', 'loading'],
}

export function canTransition(from: RunState, to: RunState): boolean {
  return RUN_TRANSITIONS[from].includes(to)
}

export function isTerminalRunState(state: RunState): boolean {
  return TERMINAL_RUN_STATES.includes(state)
}
