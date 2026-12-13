// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentReplyFailureBody, ReplyFailureRecovery } from '../../../../apps/desktop/src/components/chat/AgentReplyFailure'
import zh from '../../../../apps/desktop/src/i18n/locales/zh-CN/messaging'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { turnFailureMarker } from '@gugu/core/shared/ui/systemNotice'
import { clickElement, createNode, createReactHarness, message } from '../../../support/testHarness'

const state = vi.hoisted(() => ({ owner: 'me', session: { projectId: 'project', sessionId: 'offline-session' } as object | undefined, follow: vi.fn() }))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
vi.mock('../../../../apps/desktop/src/store/chatContext', async original => ({ ...await original<object>(), useChatStoreSelect: (pick: (store: object) => unknown) =>
  pick({ identitiesById: { agent: { id: 'agent', type: 'agent', owner_user_id: state.owner } }, profilesById: { agent: {} } }) }))
vi.mock('../../../../apps/desktop/src/components/session-watch/useAgentSessionRow', () => ({ useAgentSessionEntry: (agent: string | null) => agent ? state.session : undefined }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink: state.follow }))
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => {
  const result = key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], zh)
  return String(result ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? ''))
} }) }))
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { setLocalePreference('zh-CN'); harness = createReactHarness(); state.owner = 'me'; state.session = { projectId: 'project', sessionId: 'offline-session' }; state.follow.mockClear() })
afterEach(() => harness.cleanup())
function row(reason: Parameters<typeof turnFailureMarker>[1] = 'quota') {
  return message({ id: 'failure', content_type: 'system', sender_user_id: 'agent', client_message_id: turnFailureMarker('failure', reason), reply_to_message_id: 'source' })
}

describe('approved failure reply copy and session entry', () => {
  it.each(['rateLimited', 'network', 'timeout'] as const)('%s has no session link even for its owner', async reason => {
    await harness.render(createNode(AgentReplyFailureBody, { message: row(reason) }))
    expect(harness.container.querySelector('button')).toBeNull()
    expect(harness.container.querySelector('strong,svg')).toBeNull()
    expect(harness.container.textContent).toContain('这条没回上')
  })

  it.each(['quota', 'modelUnavailable', 'authentication'] as const)('%s opens its existing session, including an offline device entry', async reason => {
    await harness.render(createNode(AgentReplyFailureBody, { message: row(reason) }))
    const link = harness.container.querySelector<HTMLButtonElement>('[data-testid="turn-failure-open-session"]')!
    expect(link.textContent).toBe('打开会话')
    await clickElement(link)
    expect(state.follow).toHaveBeenCalledWith({ kind: 'session', sessionId: 'offline-session' })
    state.owner = 'other'
    await harness.render(createNode(AgentReplyFailureBody, { message: row(reason) }))
    expect(harness.container.querySelector('button')).toBeNull()
    expect(harness.container.textContent).toContain('恢复后再发我一次。')
  })

  it('does not invent a session entry and uses plural copy for a merged failure', async () => {
    state.session = undefined
    await harness.render(createNode(AgentReplyFailureBody, { message: { ...row(), reply_to_message_id: null, turnFailure: { count: 3, recovered: false } } }))
    expect(harness.container.querySelector('button')).toBeNull()
    expect(harness.container.textContent).toContain('刚才的消息没回上')
    expect(harness.container.textContent).not.toContain('×3')
  })

  it('restores the old text only when the recovered one-line summary is expanded', async () => {
    await harness.render(createNode(ReplyFailureRecovery, { message: { ...row(), turnFailure: { count: 2, recovered: true } }, name: 'Agent' }, createNode('span', {}, 'original text')))
    expect(harness.container.textContent).toBe('Agent 之前 2 次未完成，现已恢复。')
    await clickElement(harness.container.querySelector('button')!)
    expect(harness.container.textContent).toContain('original text')
  })
})
