import { describe, expect, it, vi } from 'vitest'
import type { PasswordSaveRequest } from '../../../packages/core/src/shared/passwordBetaProtocol'

const amended: unknown[][] = []
const asked: { conversationId: string; request: Record<string, unknown>; options: { signal?: AbortSignal; refuse?: (answer: unknown) => string | null }; answer: (value: unknown) => void }[] = []
let sessionExists = true
vi.mock('../../../apps/desktop/electron/session/main/core/asks', () => ({
  ask: (conversationId: string, request: Record<string, unknown>, options: { signal?: AbortSignal }) => {
    return new Promise(resolve => {
      asked.push({ conversationId, request, options, answer: resolve })
      options.signal?.addEventListener('abort', () => resolve('withdrawn'))
    })
  },
  amend: (...args: unknown[]) => { amended.push(args) },
}))
vi.mock('../../../apps/desktop/electron/session/main/core/session-timeline/service', () => ({ readSessionRow: () => sessionExists ? { id: 'x' } : null }))
const kept: string[] = []
vi.mock('../../../apps/desktop/electron/sessionpage/open-password-requests', () => ({ rememberPasswordRequest: (request: PasswordSaveRequest) => { kept.push(`${request.requestId}:${asked.length}`) },
  passwordRunStarting: (requestId: string) => { kept.push(`${requestId}:starting`) } }))
const { openPasswordRequest, endPasswordRequest, passwordRunStarting } = await import('../../../apps/desktop/electron/password-vault/beta-messages')

const view: PasswordSaveRequest = { kind: 'save', requestId: '55555555-5555-4555-8555-555555555555', origin: 'https://github.com', agent: 'agent-1', agentName: '研究助理',
  sessionTitle: '注册账号', sessionId: 'session-1', deviceId: 'device-1', expiresAt: Date.now() + 60_000, hint: 'A GitHub fine-grained token' }

describe('a password request waits as an Ask of its session', () => {
  it('says a run in words a surface without the card can show: nothing in them unseen', async () => {
    const { hint: _, ...rest } = view
    await openPasswordRequest({ ...rest, kind: 'run', requestId: '88888888-8888-4888-8888-888888888888', name: 'Check\u202e key', description: 'Reads it\u00ad.', command: 'true', cwd: '/', secrets: [] }, () => {})
    expect(asked.pop()!.request).toMatchObject({ title: '研究助理: Check‹U+202E› key', detail: 'Reads it‹U+00AD›.' })
  })
  it('opens in the Agent session with the card as payload, refuses answers from surfaces without the card, and ends with the outcome', async () => {
    const reject = vi.fn()
    await openPasswordRequest(view, reject)
    expect(asked).toHaveLength(1)
    // Remembered before the person is asked.
    expect(kept).toContain(`${view.requestId}:0`)
    const [{ conversationId, request, options }] = asked
    expect(conversationId).toBe('session-1')
    expect(request).toMatchObject({ itemId: view.requestId, kind: 'permission', detail: 'A GitHub fine-grained token', origin: { source: 'password', payload: view } })
    expect(options.refuse?.({ optionId: 'open', by: 'phone' })).toMatch(/computer/)
    expect(options.signal?.aborted).toBe(false)
    endPasswordRequest(view.requestId)
    expect(options.signal?.aborted).toBe(true)
    await Promise.resolve()
    expect(reject).not.toHaveBeenCalled()
  })
  it('offers surfaces without the card one answer, 「拒绝」, which turns down this request only', async () => {
    const reject = vi.fn()
    await openPasswordRequest({ ...view, requestId: '77777777-7777-4777-8777-777777777777' }, reject)
    const { request, options, answer } = asked.at(-1)!
    expect(request.options).toEqual([{ optionId: 'reject', name: 'Deny', kind: 'reject_once' }])
    expect(options.refuse?.({ optionId: 'reject', by: 'phone' })).toBeNull()
    expect(options.refuse?.({ optionId: 'open', by: 'phone' })).toMatch(/computer/)
    answer({ optionId: 'reject', by: 'phone' })
    await vi.waitFor(() => expect(reject).toHaveBeenCalledTimes(1))
  })
  it('turns the request down when its session is archived or deleted while it waits, or does what was asked for that', async () => {
    const reject = vi.fn(), gone = vi.fn()
    await openPasswordRequest({ ...view, requestId: '99999999-9999-4999-8999-999999999999' }, reject)
    asked.at(-1)!.answer('withdrawn')
    await vi.waitFor(() => expect(reject).toHaveBeenCalledTimes(1))
    await openPasswordRequest({ ...view, requestId: '99999999-9999-4999-8999-999999999998' }, reject, undefined, gone)
    asked.at(-1)!.answer('withdrawn')
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(1))
    expect(reject).toHaveBeenCalledTimes(1)
  })
  it('marks the Ask of a run that may start as running, after remembering it', async () => {
    await passwordRunStarting('session-1', 'run-1')
    expect(kept).toContain('run-1:starting')
    expect(amended).toEqual([['session-1', 'run-1', { running: true }]])
  })
  it('a session that is gone fails loudly, so the request is dropped', async () => {
    sessionExists = false
    await expect(openPasswordRequest({ ...view, requestId: '66666666-6666-4666-8666-666666666666' }, () => {})).rejects.toThrow('password_notification_unavailable')
    sessionExists = true
  })
})
