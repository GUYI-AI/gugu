import { beforeEach, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../shared/host-localization'
import { setSessionHostCopy } from '../session/main/core/host-copy'

const send = vi.hoisted(() => vi.fn())
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => ({ projectId: 'p', runtime: 'acp', archivedAt: null }) }) }) }) } }))
vi.mock('@main/db/schema', () => ({ sessions: {} }))
vi.mock('drizzle-orm', () => ({ eq: () => null }))
vi.mock('../session/main/core/sessions/sendMessage', () => ({ sendMessage: send, readAcceptedMessage: () => undefined }))
vi.mock('../password-vault/beta-messages', () => ({ endPasswordRequest: vi.fn() }))
vi.mock('./open-password-requests', () => ({ forgetPasswordRequest: vi.fn(), lapsedPasswordRequests: () => [] }))

const { deliverPasswordBetaDecision, deliverPasswordBetaSaveResult } = await import('./password-beta-delivery')

const context = /<message_context><!\[CDATA\[([\s\S]*?)\]\]><\/message_context>/
const sent = () => {
  const text = send.mock.lastCall![0].text as string
  return { context: context.exec(text)?.[1], rest: text.replace(context, '') }
}

beforeEach(() => { send.mockReset(); setSessionHostCopy(hostCatalog('en-US').sessionHost) })

it.each(['filled', 'unavailable', 'approved', 'rejected', 'expired', 'invalidated', 'cancelled'])('says a %s request in the app’s language, with the id out of the words', async (status) => {
  await deliverPasswordBetaDecision('s', 'request-1', status)
  expect(sent().context).toBe('requestId request-1')
  expect(sent().rest).not.toContain('request-1')
  expect(sent().rest).not.toMatch(/\p{Script=Han}/u)
})

it('keeps both ids of a save result for the agent only', async () => {
  await deliverPasswordBetaSaveResult('s', 'request-2', 'saved', 'credential-1')
  expect(sent().context).toBe('requestId request-2, credentialId credential-1')
  expect(sent().rest).not.toMatch(/request-2|credential-1|\p{Script=Han}/u)
})

it('follows a Chinese app', async () => {
  setSessionHostCopy(hostCatalog('zh-CN').sessionHost)
  await deliverPasswordBetaSaveResult('s', 'request-3', 'rejected')
  expect(sent().rest).toContain('本人拒绝保存')
})
