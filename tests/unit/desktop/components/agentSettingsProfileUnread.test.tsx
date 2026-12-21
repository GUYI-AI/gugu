// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hasProfile, type ContactUser } from '@gugu/core/shared/types/contacts'
import { AgentSettingsModal } from '../../../../apps/desktop/src/components/agentsettings/AgentSettingsModal'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { freshLink } from '../../../support/freshLink'
import { clickElement, contact, contactWithProfile, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

/** The settings opened for an agent whose profile is not held: no form (it would save blanks back) until it is read. */
const people = vi.hoisted(() => ({ read: vi.fn(), held: (_rows: unknown[]) => {} }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', async (original) => ({ ...await original<object>(), readRequiredDisplayIdentities: people.read }))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...await original<object>(),
  openedImRepository: async () => ({ putIdentities: async (rows: unknown[]) => people.held(rows) }) }))
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
// The agent's detail page also reads whether it answers people it cannot reply to (identity.users): off here.
vi.mock('../../../../apps/desktop/src/lib/contacts', async (original) => {
  const module = await original<typeof import('../../../../apps/desktop/src/lib/contacts')>()
  return { ...module, contactsService: { ...module.contactsService, readAgentFailureAutoReply: async () => false } }
})

const who = { id: 'agent-1', display_name: 'Helper', type: 'agent', owner_user_id: 'owner-1' } as const
const read = contactWithProfile({ ...who, bio: 'Reads the tests' })
function Settings({ held }: { held: ContactUser }) {
  const [agent, setAgent] = useState(held)
  people.held = (rows) => setAgent(rows[0] as ContactUser)
  return <AgentSettingsModal agent={agent} />
}
let harness: ReturnType<typeof createReactHarness>
const show = (held: ContactUser) => renderWithAppProviders(harness, <Settings held={held} />, { auth: { id: 'owner-1' }, contacts: { contacts: hasProfile(held) ? [held] : [] } })
const body = () => document.body.querySelector('[data-active-tab]')!
const form = () => [...body().querySelectorAll('textarea')].some(field => field.value === 'Reads the tests')
beforeEach(() => { freshLink(); harness = createReactHarness(); people.read.mockReset().mockResolvedValue([read]) })
afterEach(() => { harness.cleanup() })

it('not held: one read of that agent, then the form with what it says', async () => {
  let answer = (_rows: unknown[]) => {}
  people.read.mockReturnValue(new Promise(resolve => { answer = resolve }))
  await show(contact(who))
  expect(body().querySelector('[data-unknown]')).not.toBeNull()
  expect(body().querySelector('textarea, input')).toBeNull()
  answer([read])
  await waitForCondition(form, 'the form should show the profile read')
  expect(people.read.mock.calls).toEqual([[['agent-1']]])
})

it('the read fails: said where the form would be, and a retry that reads it', async () => {
  people.read.mockRejectedValueOnce(new Error('boom'))
  await show(contact(who))
  await waitForCondition(() => !!body().querySelector('[role="alert"]'), 'the failure should be said')
  expect(body().querySelector('[role="alert"]')!.textContent).toBe('无法读取该智能体的资料。重试')
  expect(body().querySelector('textarea, input')).toBeNull()
  await clickElement(body().querySelector<HTMLButtonElement>('[role="alert"] button')!)
  await waitForCondition(form, 'the form should show the profile read')
  expect(people.read).toHaveBeenCalledTimes(2)
})

it('the read failed and the link went: read once more when it is back', async () => {
  people.read.mockRejectedValueOnce(new Error('boom'))
  await show(contact(who))
  await waitForCondition(() => !!body().querySelector('[role="alert"]'), 'the failure should be said')
  link.os(false); link.os(true)
  await waitForCondition(form, 'the form should show the profile read')
  expect(people.read).toHaveBeenCalledTimes(2)
})

it('held: the form at once, and no read', async () => {
  await show(read)
  expect(form()).toBe(true)
  expect(people.read).not.toHaveBeenCalled()
})
