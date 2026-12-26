// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useOwnedAgents } from '../../../../apps/desktop/src/components/settings/channels/channelAgents'
import { setPresenceBusContext } from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { freshLink } from '../../../support/freshLink'
import { contactWithProfile, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

/** A list of my agents reads their status only while it is seen. */
const wire = vi.hoisted(() => ({ asked: [] as string[][] }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  return { getCurrentAuthUserId: () => 'owner-1', dataClient: {
    realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' } }),
    schema: () => ({ rpc: (_name: string, args: { p_agent_user_ids: string[] }) => { wire.asked.push(args.p_agent_user_ids); return new Promise(() => {}) } }),
  } }
})

const who = { id: 'agent-1', display_name: 'Helper', type: 'agent', owner_user_id: 'owner-1' } as const
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { freshLink(); wire.asked.length = 0; setPresenceBusContext({ currentUserId: 'owner-1' }); harness = createReactHarness() })
afterEach(() => { harness.cleanup(); setPresenceBusContext({ currentUserId: null }) })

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
