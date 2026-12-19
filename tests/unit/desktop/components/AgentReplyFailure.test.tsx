// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentReplyFailureBody } from '../../../../apps/desktop/src/components/chat/AgentReplyFailure'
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

const RAW = 'API Error: Request rejected (429) · This request would exceed your rate limit.'
const action = () => harness.container.querySelector('[data-testid="turn-failure-open-session"]')

describe('a failure reply says the error as written, with one way on', () => {
  it.each(['rateLimited', 'network', 'timeout', 'generic', 'deliveryRejected', 'outcomeUnknown', 'appUnavailable'] as const)('%s: the word and the raw error, no session link', async reason => {
    await harness.render(createNode(AgentReplyFailureBody, { message: { ...row(reason), content: RAW } }))
    expect(harness.container.querySelector('[data-failure-word]')!.textContent).toBe('失败')
    expect(harness.container.querySelector('[data-failure-raw]')!.textContent).toBe(RAW)
    expect(action()).toBeNull()
  })

  it.each(['quota', 'modelUnavailable', 'authentication'] as const)('%s opens its owner\'s session; nobody else gets the link', async reason => {
    await harness.render(createNode(AgentReplyFailureBody, { message: { ...row(reason), content: RAW } }))
    const link = action() as HTMLButtonElement
    expect(link.textContent).toBe('打开会话')
    await clickElement(link)
    expect(state.follow).toHaveBeenCalledWith({ kind: 'session', sessionId: 'offline-session' })
    state.owner = 'other'
    await harness.render(createNode(AgentReplyFailureBody, { message: { ...row(reason), content: RAW } }))
    expect(action()).toBeNull()
    expect(harness.container.querySelector('[data-failure-raw]')!.textContent).toBe(RAW)
  })

  it('opens to the whole error in place', async () => {
    const content = 'Authentication required\n{"error": {"message": "token expired"}}'
    await harness.render(createNode(AgentReplyFailureBody, { message: { ...row('generic'), content } }))
    await clickElement(harness.container.querySelector<HTMLButtonElement>('[data-detail-toggle]')!)
    expect(harness.container.querySelector('pre[data-failure-raw]')!.textContent).toBe(content)
  })
})
