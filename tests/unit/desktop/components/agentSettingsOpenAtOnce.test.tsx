// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentSettingsHost } from '../../../../apps/desktop/src/components/AgentSettingsHost'
import { useOwnedAgents } from '../../../../apps/desktop/src/components/settings/channels/channelAgents'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import { setPresenceBusContext } from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { freshLink } from '../../../support/freshLink'
import { contact, contactWithProfile, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

/** Pressed 「智能体设置」 on a slow link: the settings are there at once, whatever of the agent is still on its way. */
const wire = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  return { getCurrentAuthUserId: () => 'owner-1', dataClient: {
    realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' } }),
    schema: () => ({ rpc: (_name: string, args: { p_agent_user_ids: string[] }) => { wire.asked.push(args.p_agent_user_ids); return new Promise(() => {}) } }),
  } }
})
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...await original<object>(), openedImRepository: async () => ({ putIdentities: async () => undefined }) }))
const people = vi.hoisted(() => ({ read: vi.fn(() => new Promise(() => {})) }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', async (original) => ({ ...await original<object>(), readRequiredDisplayIdentities: people.read }))

const who = { id: 'agent-1', display_name: 'Helper', type: 'agent', owner_user_id: 'owner-1' } as const
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { freshLink(); wire.asked.length = 0; setPresenceBusContext({ currentUserId: 'owner-1' }); harness = createReactHarness() })
afterEach(() => { harness.cleanup(); setPresenceBusContext({ currentUserId: null }) })

it('its identity is held, its profile and status are not: the settings open with its name and a placeholder', async () => {
  const held = contact(who)
  await renderWithAppProviders(harness, <AgentSettingsHost />, { auth: { id: 'owner-1' }, chat: { identitiesById: { 'agent-1': held } } as never, contacts: {} })
  await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openAgentSettings, { detail: { agentUserId: 'agent-1' } })) })
  const modal = document.body.querySelector('[data-testid="agent-settings-modal"]')!
  expect(modal.textContent).toContain('Helper')
  expect(modal.querySelector('[data-active-tab] [data-unknown]')).not.toBeNull()
  expect(modal.querySelector('textarea, input')).toBeNull()
  await waitForCondition(() => people.read.mock.calls.length > 0, 'the agent should be read')
  expect(people.read.mock.calls).toEqual([[['agent-1']]])
  // Its profile comes; its status still does not.
  const read = contactWithProfile({ ...who, bio: 'Reads the tests' })
  await renderWithAppProviders(harness, <AgentSettingsHost />, { auth: { id: 'owner-1' }, contacts: { contacts: [read] } })
  expect([...document.body.querySelectorAll('[data-testid="agent-settings-modal"] textarea')].some(field => (field as HTMLTextAreaElement).value === 'Reads the tests')).toBe(true)
})

it('a list of my agents nobody sees looks at no status; shown, at each', async () => {
  const mine = ['a', 'b'].map(id => contactWithProfile({ ...who, id }))
  function List({ shown }: { shown: boolean }) { return <p>{useOwnedAgents(shown).length}</p> }
  const show = (shown: boolean) => renderWithAppProviders(harness, <List shown={shown} />, { auth: { id: 'owner-1' }, contacts: { contacts: mine } })
  await show(false)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(wire.asked).toEqual([])
  await show(true)
  await waitForCondition(() => wire.asked.length > 0, 'the agents shown should be looked at')
  expect(wire.asked).toEqual([['a', 'b']])
})
