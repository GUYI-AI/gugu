import { describe, expect, it } from 'vitest'
import { startPhase, startWordOf, type LifeView } from '@/session/shared/core/sessions/session-life'

const view = (over: Partial<LifeView>): LifeView => ({
  sessionId: 's', version: 1, kind: 'starting', stage: null, pending: { count: 0, items: [] }, hold: null,
  failure: null, lastExit: null, nativeSession: null, ...over,
})
const at = (stage: NonNullable<LifeView['stage']>['at'], step: NonNullable<NonNullable<LifeView['stage']>['step']>['at'] | null = null) =>
  ({ at: stage, index: 1, total: 7 as const, since: 0, step: step ? { at: step, since: 0 } : null })

describe('the one start phase the desktop chat and the phone draw', () => {
  it('folds the seven stages and the engine steps into four words', () => {
    expect(startWordOf('identity')).toBe('prepare')
    expect(startWordOf('capabilities')).toBe('prepare')
    expect(startWordOf('cli')).toBe('engine-check')
    expect(startWordOf('process')).toBe('engine')
    expect(startWordOf('channel', null)).toBe('engine')
    expect(startWordOf('channel', 'checking-executable')).toBe('engine-check')
    expect(startWordOf('channel', 'starting-engine')).toBe('engine')
    expect(startWordOf('channel', 'opening-session')).toBe('session')
    expect(startWordOf('platform')).toBeNull()
  })

  it('says starting or restoring from the host, with the step word, and connecting while on the model service', () => {
    expect(startPhase(view({ stage: at('channel', 'opening-session') }))).toBe('starting:session')
    expect(startPhase(view({ resumes: true, stage: at('process') }))).toBe('restoring:engine')
    expect(startPhase(view({ resumes: true, stage: at('platform') }))).toBe('connecting')
    expect(startPhase(view({ kind: 'dormant', pending: { count: 1, items: [] } }))).toBe('starting')
  })

  it('is nothing for a session that is not starting', () => {
    expect(startPhase(null)).toBeUndefined()
    expect(startPhase(view({ kind: 'ready' }))).toBeUndefined()
    expect(startPhase(view({ kind: 'dormant', hold: 'user-stop', pending: { count: 1, items: [] } }))).toBeUndefined()
  })
})
