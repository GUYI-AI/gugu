import { describe, expect, it } from 'vitest'
import type { SessionInput } from '../sessionInput'
import { projectSenderSessionInputs, projectSessionPendingInput, senderInputDelivery } from './pendingSessionInput'

const input = (id: string, extra: Partial<SessionInput> = {}): SessionInput => ({
  id, accountId: 'a', deviceId: null, sessionId: 's', text: id, createdAt: 1, queued: false, ...extra })

describe('a session input waiting behind another in its lane', () => {
  it('is drawn after the one drawn as the next turn until its host holds it', () => {
    // The first one's files are still going up: the lane holds the others on this device.
    const sender = [input('big', { heldFiles: [{ id: 'f', name: 'big.txt' }] }), input('a7'), input('b7')]
    const drawn = projectSessionPendingInput(null, sender, [], [], false)
    expect(drawn?.id).toBe('big')
    expect(projectSenderSessionInputs(sender, [], [], drawn!.id).map(prompt => [prompt.id, prompt.delivery?.state]))
      .toEqual([['a7', 'sending'], ['b7', 'sending']])
    // One its host holds is its host row's to draw.
    expect(projectSenderSessionInputs(sender, [{ messageId: 'a7' } as never], [], 'big').map(prompt => prompt.id)).toEqual(['b7'])
  })
})

describe('senderInputDelivery', () => {
  const failure = { code: 'send-failed' as const, message: 'egress timeout' }

  it('shows an input not answered after its attempts as not sent, with its resend', () => {
    expect(senderInputDelivery(input('x', { failure, undelivered: true }))).toMatchObject({ state: 'failed', retryable: true })
    expect(senderInputDelivery(input('x', { failure }))).toMatchObject({ state: 'waiting' })
  })

  it('offers no resend when its files must be chosen again', () => {
    expect(senderInputDelivery(input('x', { failure: { ...failure, needsFile: true }, admission: 'rejected' })))
      .toMatchObject({ state: 'failed', retryable: false })
  })
})
