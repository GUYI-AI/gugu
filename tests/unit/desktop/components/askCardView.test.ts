// @vitest-environment jsdom
// An approval in a group (@@@ask-cards): everyone reads that it waits and how it ended, never what it asks. Its owner reads
// it from the session and answers it there with one press; nobody else reads any session or gets a control.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { QuestionCard } from '../../../../packages/core/src/shared/ui/agentCardModels'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const respond = vi.fn(async (_answer: Record<string, unknown>) => ({ accepted: true, settlement: {} }))
let viewer = 'owner-1'
let settlement: Record<string, unknown> | null = null
const reads: boolean[] = []

vi.mock('../../../../apps/desktop/src/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'claude' }))
vi.mock('../../../../apps/desktop/src/lib/avatarIdentity', async original => ({ ...await original<object>(), useAvatarIdentity: () => ({ display_name: 'Alice' }) }))
vi.mock('../../../../apps/desktop/src/store/auth', async (original) => ({ ...await original<object>(), useAuth: () => ({ user: { id: viewer } }) }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', async (original) => ({
  ...await original<object>(), useDevicesStore: () => ({ devices: viewer === 'owner-1' ? [{ device_id: 'device-1', is_current_device: false }] : [] }),
}))
vi.mock('../../../../apps/desktop/src/components/session-watch/use-timeline-session', () => ({
  useTimelineSession: (_client: unknown, _by: string, _device: string | null, _session: string | null, enabled: boolean) => {
    reads.push(enabled)
    return { timeline: { settlements: enabled && settlement ? { 'request-1': settlement } : {} }, respond, link: 'ok' }
  },
}))

const { QuestionCardView } = await import('../../../../apps/desktop/src/components/chat/QuestionCardView')

const CARD: QuestionCard = {
  v: 1, type: 'question', text: '有一项请求等主人处理', options: [], ownerUserId: 'owner-1', questionId: 'agent-question:m1',
  itemId: 'request-1', sessionId: 'session-1', projectId: 'project-1', deviceId: 'device-1', machineLabel: 'Mac',
}
const pending = {
  itemId: 'request-1', kind: 'permission', state: 'pending', optionId: null, origin: { source: 'harness-permission' },
  title: 'Bash', detail: 'rm -rf build', about: 'command',
  options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); viewer = 'owner-1'; settlement = pending; reads.length = 0; respond.mockClear() })
afterEach(() => { harness.cleanup() })
const render = (card: QuestionCard = CARD) => renderWithAppProviders(harness, createNode(QuestionCardView, { card, agentUserId: 'agent-7', time: '10:21' }))
const text = () => harness.container.textContent

describe('approval card in a group', () => {
  it('shows its owner the request and answers it with one press', async () => {
    await render()
    expect(text()).toContain('rm -rf build')
    await act(async () => { harness.container.querySelector<HTMLButtonElement>('[data-option-kind="allow_once"]')!.click() })
    expect(respond).toHaveBeenCalledWith({ itemId: 'request-1', kind: 'permission', optionId: 'once' })
  })

  it('shows a colleague that it waits, with no content, no control and no session read', async () => {
    viewer = 'colleague-1'
    await render()
    expect(text()).toContain('等 Alice 处理')
    expect(text()).not.toContain('rm -rf')
    expect(harness.container.querySelector('button, textarea')).toBeNull()
    expect(reads.every(enabled => !enabled)).toBe(true)
  })

  it.each([['allowed', '已批准'], ['rejected', '已拒绝']])('says a published %s result and nothing else', async (decision, words) => {
    viewer = 'colleague-1'
    await render({ ...CARD, settled: { state: 'answered', at: '2027-01-01T00:00:00Z', answers: [{ selected: [decision] }] } })
    expect(text()).toContain(words)
    expect(harness.container.querySelector('button')).toBeNull()
  })
})
