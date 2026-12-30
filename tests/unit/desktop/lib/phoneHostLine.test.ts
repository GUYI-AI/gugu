// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { createSession, fetchCreateOptions, machineRpc, sendSessionInput } from '../../../../apps/desktop/src/lib/sessionpageRpc'

/** A phone's host answers with the value itself; callers read it as they read any other machine's answer. */
const phone = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', async (original) => ({ ...await original<object>(), invokePhoneHost: phone }))

beforeEach(() => phone.mockReset())

it('reads a phone host answer whether other hosts wrap that method or not', async () => {
  phone.mockResolvedValue({ projects: [] })
  await expect(fetchCreateOptions('phone-1', true)).resolves.toEqual({ projects: [] })
  phone.mockResolvedValue({ projectId: 'p', sessionId: 's' })
  await expect(machineRpc('phone-1', false, true).sessionTimeline.sessionOfAgent('user:a')).resolves.toEqual({ projectId: 'p', sessionId: 's' })
  expect(phone.mock.calls).toEqual([
    ['phone-1', 'sessionTimeline.sessionCreateOptions', []],
    ['phone-1', 'sessionTimeline.sessionOfAgent', ['user:a']],
  ])
})

it('maps default archive to the safe retained option even on older phone hosts', async () => {
  phone.mockResolvedValue({ archived: [], unreached: [] })
  await machineRpc('phone-1', false, true).sessions.archiveRetainingIdentity('p', 's')
  expect(phone).toHaveBeenCalledExactlyOnceWith('phone-1', 'sessions.archiveSession', ['p', 's', { withChildren: false, removeSocialIdentity: false }])
})

it('asks a phone host to create under the request id of the creation', async () => {
  phone.mockResolvedValue({ conversationId: 'made' })
  const request = { harness: 'pi', prompt: 'go', projectId: 'p', clientRequestId: 'request-1' }
  await createSession('phone-1', request, true)
  expect(phone).toHaveBeenCalledExactlyOnceWith('phone-1', 'sessionTimeline.sessionCreate', [request], 'request-1')
})

it('sends a phone host an input under its own name for the id, and takes accepted as the receipt', async () => {
  phone.mockResolvedValue({ accepted: true })
  await expect(sendSessionInput('phone-1', { conversationId: 's', text: 'go', clientMessageId: 'input-1' }, true)).resolves.toEqual({ clientMessageId: 'input-1' })
  expect(phone).toHaveBeenCalledExactlyOnceWith('phone-1', 'sessionTimeline.sessionSend', [{ conversationId: 's', text: 'go', clientRequestId: 'input-1' }])
  phone.mockResolvedValue({})
  await expect(sendSessionInput('phone-1', { conversationId: 's', text: 'go', clientMessageId: 'input-2' }, true)).rejects.toMatchObject({ failure: { code: 'phone-unconfirmed' } })
})
