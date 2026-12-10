import { describe, expect, it } from 'vitest'

import { canTransition, RUN_STATES, RUN_TRANSITIONS, type RunState } from '../src/index.js'

describe('run state machine', () => {
  it('allows the happy-path chain pending → … → done', () => {
    const chain: RunState[] = [
      'pending',
      'extracting',
      'staged',
      'normalizing',
      'loading',
      'reconciling',
      'done',
    ]
    for (let i = 0; i < chain.length - 1; i++) {
      expect(canTransition(chain[i]!, chain[i + 1]!)).toBe(true)
    }
  })

  it('allows reconciling → done_with_exceptions', () => {
    expect(canTransition('reconciling', 'done_with_exceptions')).toBe(true)
  })

  it('lets every non-terminal state fail', () => {
    for (const state of RUN_STATES) {
      if (state === 'done' || state === 'done_with_exceptions' || state === 'failed') continue
      expect(canTransition(state, 'failed'), `${state} → failed`).toBe(true)
    }
  })

  it('resumes a failed run at extracting, normalizing or loading', () => {
    expect(canTransition('failed', 'extracting')).toBe(true)
    expect(canTransition('failed', 'normalizing')).toBe(true)
    expect(canTransition('failed', 'loading')).toBe(true)
  })

  it('never leaves a terminal state', () => {
    for (const to of RUN_STATES) {
      expect(canTransition('done', to)).toBe(false)
      expect(canTransition('done_with_exceptions', to)).toBe(false)
    }
  })

  it('rejects skipping stages', () => {
    expect(canTransition('pending', 'loading')).toBe(false)
    expect(canTransition('extracting', 'loading')).toBe(false)
  })

  it('lists every state exactly once in the transition table', () => {
    expect(Object.keys(RUN_TRANSITIONS).sort()).toEqual([...RUN_STATES].sort())
  })
})
