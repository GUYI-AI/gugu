// @vitest-environment jsdom
// SPEC §8 (D5): the contacts lists the account log keeps current are not read again when the link comes back, nor when
// one more surface shows them; the log's events and its whole read after a skipped stretch are what read them.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { freshReplicaAccount } from '../../../support/replicaAccount'
import { currentLink, noteOs, noteSocket, onLink } from '@/lib/connection/connectionOwner'

const reads: Record<string, number> = {}
const count = (name: string) => { reads[name] = (reads[name] ?? 0) + 1 }
vi.mock('@/lib/contacts', () => ({
  contactsService: {
    getContacts: async () => { count('relations'); return [] },
    getContactGroups: async () => { count('labels'); return [] },
    getReceivedRequests: async () => { count('requests'); return [] },
    getSentRequests: async () => [],
    searchUsers: async () => [],
  },
}))
vi.mock('@/lib/groupInvitations', () => ({ listGroupInvitations: async () => [] }))
vi.mock('@/lib/groupJoinRequests', () => ({ listManagedGroupJoinRequests: async () => { count('joinRequests'); return [] } }))
vi.mock('@/lib/identityReadAdapter', () => ({ readRequiredDisplayIdentities: async () => [] }))
vi.mock('@/lib/imRepository', () => ({ openedImRepository: async () => ({ putIdentities: async () => undefined }) }))

let harness: ReturnType<typeof createReactHarness>
let models: typeof import('@/lib/contactsReplicas')
let useReplica: typeof import('@/lib/replica')['useReplica']

function Contacts() {
  useReplica(models.contactRelations, [])
  useReplica(models.contactRequests, [])
  useReplica(models.groupJoinRequests, ['g-1'])
  useReplica(models.contactGroups, [])
  return null
}
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(10) })

beforeEach(async () => {
  vi.useFakeTimers()
  for (const name of Object.keys(reads)) delete reads[name]
  const replica = await freshReplicaAccount('me')
  useReplica = replica.useReplica
  resetConnectionOwner()
  replica.readByLink((set) => { set(currentLink()); return onLink(set) })
  models = await import('@/lib/contactsReplicas')
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

it('the link going down and coming back reads none of the lists the log keeps, the contact labels included', async () => {
  act(() => noteSocket('open'))
  await harness.render(createNode(Contacts, {}))
  await settle()
  expect(reads).toEqual({ relations: 1, requests: 1, joinRequests: 1, labels: 1 })

  act(() => noteOs(false))
  expect(currentLink()).toBe('down')
  act(() => { noteOs(true); noteSocket('open') })
  await settle()
  expect(reads).toEqual({ relations: 1, requests: 1, joinRequests: 1, labels: 1 })
})

it('one more surface showing them reads nothing; an event of the log reads its list again', async () => {
  act(() => noteSocket('open'))
  await harness.render(createNode(Contacts, {}))
  await settle()
  await harness.render([createNode(Contacts, { key: 'a' }), createNode(Contacts, { key: 'b' })])
  await settle()
  expect(reads).toMatchObject({ relations: 1, requests: 1, joinRequests: 1 })

  await act(async () => { await models.refreshStrictly(models.contactRelations) })
  expect(reads.relations).toBe(2)
})
