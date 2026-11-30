// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { answerOwnedAgentAvatarChanges, requestOwnedAgentAvatarChange } from '../../../apps/desktop/src/lib/ownedAgentAvatarRequest'

// An agent's face is changed by the shell's one writer, asked over the window from either bundle; unanswered is a failure.
it('the shell answers each change once and the asker waits for its write', async () => {
  const first = vi.fn(async () => {})
  const second = vi.fn(async () => {})
  const stopFirst = answerOwnedAgentAvatarChanges(first)
  const stopSecond = answerOwnedAgentAvatarChanges(second)
  const file = new File(['png'], 'me.png', { type: 'image/png' })
  await requestOwnedAgentAvatarChange({ agentId: 'agent-1', file })
  expect(first).toHaveBeenCalledExactlyOnceWith({ agentId: 'agent-1', file })
  expect(second).not.toHaveBeenCalled()
  stopFirst()
  stopSecond()
})

it('a failed write fails the asker', async () => {
  const stop = answerOwnedAgentAvatarChanges(async () => { throw new Error('denied') })
  await expect(requestOwnedAgentAvatarChange({ agentId: 'agent-1', file: null })).rejects.toThrow('denied')
  stop()
})

it('nobody to answer (no shell) is a failure, not a silent no-op', async () => {
  await expect(requestOwnedAgentAvatarChange({ agentId: 'agent-1', file: null })).rejects.toThrow('not available here')
})
