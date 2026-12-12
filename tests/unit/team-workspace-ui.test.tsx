// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { pressBack } from '@/components/ui/sheetStack'
import { TeamApiError } from '@/session/shared/team/errors'
import { OPEN_LINK_TARGET, type LinkNavigation } from '@/lib/guguLinks'
import { refreshTag } from '@/lib/replica'
import { TEAM } from '@/features/team/replicas'
import type { AccountRevisionListener } from '@/lib/accountRevisionCoordinator'
import { TeamAccessGate, TeamProvider } from '@/features/team/context'
import { TeamPage } from '@/features/team/TeamPage'
import { WORKSPACE } from '@/features/team/teamWorkspaceApi'
import { mockTeamApi, teamApiDouble, teamUser } from '../fixtures/teamEdition'
import { until as waitUntil } from '../support/awaitCondition'
import { chat, createReactHarness, renderWithAppProviders } from '../support/testHarness'
import type { TeamRole } from '@/session/shared/team/types'

const rpc = vi.hoisted(() => vi.fn<(name: string, args: Record<string, unknown>) => unknown>())
vi.mock('@/features/team/runtime', async () => (await import('../fixtures/teamEdition')).teamRuntimeDouble)
vi.mock('@/lib/supabase', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/supabase')>()
  return { ...original, getCurrentAuthUserId: async () => 'team-person-lin',
    dataClient: new Proxy(original.dataClient, { get(target, key, receiver) {
      if (key === 'rpc') return (name: string, args: Record<string, unknown>) => {
        const promise = Promise.resolve(rpc(name, args))
        return Object.assign(promise, { abortSignal: () => promise })
      }
      return Reflect.get(target, key, receiver)
    } }) }
})
let harness: ReturnType<typeof createReactHarness>
let version = 0
const rosterListeners = new Set<AccountRevisionListener>()
let units: {id: string; name: string; parent_id: string | null; has_children: boolean}[] = []
const initial = { id: 'ops-01', name: 'Operations', parent_id: null, has_children: true }
const child = { id: 'ops-02', name: 'Product studio', parent_id: 'ops-01', has_children: false }
const member = { id: 'member-lin', identity_id: teamUser.id, name: '林晓', avatar: null, role: 'member', gugu_number: 635812, unit_id: 'ops-01' }
const page = (rows: unknown[], extra = {}) => ({ data: { version: 1, team_id: 'team-ming', revision: version, next_cursor: null, rows, ...extra }, error: null })
const missing = { data: null, error: { code: 'PGRST202', message: 'missing function' } }
function testRpc(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'team_org_page': {
      switch (args.p_view) {
        case 'units': return page(units.filter(unit => unit.parent_id === args.p_container_id))
        case 'path': return page(args.p_container_id === child.id ? [initial, child] : [initial])
        case 'audit': return page(version ? [{ revision: version, actor_member_id: 'member-lin', actor_name: '林晓',
          action: 'create', target_id: 'new-unit-01', target_name: 'Finance', old_unit_id: null, new_unit_id: null, occurred_at: '2026-12-01T12:00:00Z' }] : [])
        default: return page([member])
      }
    }
    case 'team_org_mutate': {
      version++
      units = [...units, { id: 'new-unit-01', name: String(args.p_name), parent_id: null, has_children: false }]
      return { data: { team_id: 'team-ming', revision: version, target_id: 'new-unit-01' }, error: null }
    }
    case 'team_agents_page': return page([{ id: 'agent-11', name: 'Kite', avatar: null, owner_id: member.id, owner_name: member.name, unit_id: member.unit_id }])
    case 'team_agent_rooms_page': return page([{ id: 'group-q1', name: 'Planning' }, { id: 'group-h1', name: 'Delivery' }], { agent_id: 'agent-11' })
    case 'team_agent_activity_overview': return page([{ id: 'recent-post-11', occurred_at: '2026-12-01T12:02:00Z', kind: 'posted_as_agent',
      agent_id: 'agent-11', agent_name: 'Kite', owner_id: member.id, room_id: 'group-h1', room_name: 'Delivery' }],
      { days: args.p_days, source: 'recent_shared_posts' })
    case 'team_agent_room_activity': return page([{ id: 'post-11', occurred_at: '2026-12-01T12:02:00Z', kind: 'posted_as_agent' }],
      { room_id: args.p_room_id, agent_id: args.p_agent_id, source: 'shared_posts' })
    default: return missing
  }
}
async function open(role: TeamRole, hideFirst = false, api = mockTeamApi(role)) {
  teamApiDouble.current = api
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><TeamPage /></TeamAccessGate></TeamProvider>,
    { auth: teamUser, chat: { chats: [chat({ id: 'group-q1', kind: 'group', hidden: hideFirst })],
      subscribeAccountRevision: (events, listener) => {
        if (events.includes('chat_members_changed')) rosterListeners.add(listener)
        return () => { rosterListeners.delete(listener) }
      } } })
  await until(() => !!item('Seats & credits'))
}
const until = (check: () => boolean) => waitUntil('team workbench UI', check)
function item(label: string, scope: ParentNode = harness.container) {
  return Array.from(scope.querySelectorAll('button')).find(button => button.textContent?.trim() === label)
}
function kiteButton() {
  return Array.from(harness.container.querySelectorAll<HTMLButtonElement>('.gg-team-workspace-list button'))
    .find(el => el.querySelector('strong')?.textContent === 'Kite')
}
async function press(label: string, scope?: ParentNode) {
  const target = item(label, scope)
  expect(target, label).toBeTruthy()
  await act(async () => { target?.click() })
}
function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(async () => {
  await i18n.changeLanguage('en-US')
  rpc.mockReset()
  rpc.mockImplementation(testRpc)
  version = 0
  rosterListeners.clear()
  units = [initial, child]
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

it('leads a regular team member from a department to visible Agents and a selected room only', async () => {
  await open('member')
  await press('Organization')
  await until(() => !!item('Operations'))
  expect(item('Create department')).toBeUndefined()
  await press('Operations')
  await until(() => !!item('Show subdepartments'))
  await press('Show subdepartments')
  await until(() => !!item('Product studio'))
  await until(() => !!item('View Agents'))
  await press('View Agents')
  await until(() => !!kiteButton())
  const agent = kiteButton()!
  await act(async () => { agent.click() })
  await until(() => !!item('Delivery'))
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity')).toHaveLength(0)
  await press('Delivery')
  await until(() => !!harness.container.querySelector('time'))
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity').map(([, args]) => args.p_room_id)).toEqual(['group-h1'])
})

it('creates a real department through the mutation contract, then opens the attributed audit', async () => {
  await open('admin')
  await press('Organization')
  await until(() => !!item('Create department'))
  await press('Create department')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const input = dialog.querySelector<HTMLInputElement>('input')!
  await act(async () => setInput(input, 'Finance'))
  await press('Save', dialog)
  await until(() => !document.querySelector('[role="dialog"]') && !!item('Finance'))
  const mutations = rpc.mock.calls.filter(([name]) => name === 'team_org_mutate')
  expect(mutations).toHaveLength(1)
  expect(mutations[0]?.[1]).toMatchObject({ p_expected_revision: 0, p_name: 'Finance', p_action: 'create' })
  await press('Governance')
  await until(() => harness.container.textContent?.includes('Created department') === true)
  const audit = harness.container.querySelector('.gg-team-workspace-audit')!
  expect(audit.querySelector('strong')?.textContent).toBe('Created department · Finance')
  expect(audit.textContent).toContain('By 林晓')
  const references = audit.querySelector<HTMLDetailsElement>('details')!
  expect(references.open).toBe(false)
  expect(references.textContent).toContain('Target new-unit-01')
})

it('opens the inactive assignments for the chosen department and its normal Unassign dialog', async () => {
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'inactive_assignments' && args.p_container_id === initial.id) {
      return page([{ id: 'member-disabled-rui', name: 'Rui', state: 'disabled' }])
    }
    return testRpc(name, args)
  })
  await open('admin')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Show inactive assignments'))
  expect(rpc.mock.calls.some(([, args]) => args.p_view === 'inactive_assignments')).toBe(false)
  await press('Show inactive assignments')
  await until(() => !!item('Unassign'))
  expect(item('Show inactive assignments')?.getAttribute('aria-pressed')).toBe('true')
  expect(rpc.mock.calls.filter(([, args]) => args.p_view === 'inactive_assignments').map(([, args]) => args.p_container_id))
    .toEqual([initial.id])
  expect(item('Unassign')?.closest('li')?.textContent).toContain('Rui')
  expect(item('Unassign')?.closest('li')?.textContent).toContain('Disabled')
  await press('Unassign')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('Rui')
  await press('Cancel', dialog)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(rpc.mock.calls.some(([name]) => name === 'team_org_mutate')).toBe(false)
})

it('keeps the real leaf sibling page, requests children only on disclosure, and pins selected queries to the resolved revision', async () => {
  const another = { id: 'ops-03', name: 'Support Readiness', parent_id: initial.id, has_children: false }
  units.push(another)
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path') {
      const selected = units.find(row => row.id === args.p_container_id)!
      return page((selected.parent_id ? [initial, selected] : [selected]).map(({ id, name, parent_id }) => ({ id, name, parent_id })))
    }
    return testRpc(name, args)
  })
  await open('member')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Show subdepartments'))
  const reads = () => rpc.mock.calls.filter(([name]) => name === 'team_org_page').map(([, args]) => args)
  const subtreeReads = () => reads().filter(args => args.p_view === 'units' && args.p_container_id === initial.id)
  expect(subtreeReads()).toEqual([])
  await press('Show subdepartments')
  await until(() => !!item('Product studio'))
  expect(subtreeReads()).toHaveLength(1)
  expect(subtreeReads()[0]?.p_expected_revision).toBe(0)
  await press('Product studio')
  await until(() => !!item('Support Readiness') && harness.container.querySelector('[aria-current="location"]')?.textContent === 'Product studio')
  expect(item('Show subdepartments')).toBeUndefined()
  await press('Support Readiness')
  await until(() => harness.container.querySelector('[aria-current="location"]')?.textContent === 'Support Readiness')
  expect(harness.container.querySelectorAll('[aria-current="location"]')).toHaveLength(1)
  expect(item('Product studio')).toBeTruthy()
  expect(reads().filter(args => args.p_view === 'units' && args.p_container_id === another.id)).toEqual([])
  await until(() => reads().some(args => args.p_view === 'people' && args.p_container_id === another.id))
  expect(reads().filter(args => args.p_view === 'people').map(args => args.p_expected_revision)).toEqual([0, 0, 0])
})

it('retains an ordinary sibling cursor on selection and pins off-page search matches to the verified path', async () => {
  const first = Array.from({ length: 50 }, (_, index) => ({ id: 'first-' + index, name: 'Division ' + index, parent_id: null, has_children: false }))
  const north = { id: 'north', name: 'North', parent_id: null, has_children: false }
  const south = { id: 'south', name: 'South', parent_id: null, has_children: false }
  const east = { id: 'east', name: 'East', parent_id: null, has_children: false }
  rpc.mockImplementation((name, args) => {
    if (name !== 'team_org_page') return testRpc(name, args)
    if (args.p_view === 'path') {
      const resolved = [...first, north, south, east].find(row => row.id === args.p_container_id)!
      const { id, name: title, parent_id } = resolved
      return page([{ id, name: title, parent_id }])
    }
    if (args.p_view !== 'units') return testRpc(name, args)
    if (args.p_query === 'East') return page([east])
    return args.p_after ? page([north, south, east]) : page(first, { next_cursor: 'dept-page-two' })
  })
  await open('member')
  await press('Organization')
  await until(() => !!item('Next'))
  await press('Next')
  await until(() => !!item('North'))
  item('North')?.focus()
  await press('North')
  await until(() => !!item('South') && document.activeElement === item('North') &&
    harness.container.querySelector('[aria-current="location"]')?.textContent === 'North')
  item('South')?.focus()
  await press('South')
  await until(() => document.activeElement === item('South') &&
    harness.container.querySelector('[aria-current="location"]')?.textContent === 'South')
  expect(harness.container.textContent).toContain('Page 2')
  const requests = () => rpc.mock.calls.filter(([name, args]) => name === 'team_org_page' && args.p_view === 'units')
    .map(([, args]) => [args.p_query, args.p_after, args.p_expected_revision])
  expect(requests().filter(([search, position]) => !search && position === 'dept-page-two')).toHaveLength(1)
  await press('Previous')
  await until(() => !!item('Division 0'))
  const box = harness.container.querySelector<HTMLInputElement>('input[aria-label="Search by the start of a department name"]')!
  await act(async () => setInput(box, 'East'))
  await until(() => !!item('East'))
  await press('East')
  await until(() => harness.container.querySelector('[aria-current="location"]')?.textContent?.includes('not on this page') === true)
  const node = harness.container.querySelector('[aria-current="location"]')!
  expect(node.getAttribute('data-org-unit')).toBe(east.id)
  expect(harness.container.querySelectorAll('[aria-current="location"]')).toHaveLength(1)
  expect(requests().some(([query, cursor, expected]) => query === 'East' && cursor === null && expected === 0)).toBe(true)
})

it('offers one explicit lookup for an off-page department whose child evidence is from an earlier revision', async () => {
  const branch = { id: 'off-page', name: 'Product off page', parent_id: null, has_children: true }
  const descendant = { id: 'known-child', name: 'Research Enablement', parent_id: branch.id, has_children: false }
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === branch.id) {
      const { id, name: title, parent_id } = branch
      return page([{ id, name: title, parent_id }])
    }
    if (name === 'team_org_page' && args.p_view === 'units') {
      if (args.p_container_id === branch.id) return page([descendant])
      if (args.p_query === 'Product') return page([branch])
      return page([initial])
    }
    return testRpc(name, args)
  })
  await open('member')
  await press('Organization')
  await until(() => !!item('Operations'))
  const box = harness.container.querySelector<HTMLInputElement>('input[aria-label="Search by the start of a department name"]')!
  await act(async () => setInput(box, 'Product'))
  await until(() => !!item(branch.name))
  await press(branch.name)
  await until(() => !!item('Show subdepartments'))
  const childReads = () => rpc.mock.calls.filter(([name, args]) =>
    name === 'team_org_page' && args.p_view === 'units' && args.p_container_id === branch.id)
  expect(childReads()).toHaveLength(0)
  version = 1
  await act(async () => { await refreshTag(WORKSPACE) })
  await until(() => !!item('Check for subdepartments'))
  expect(childReads()).toHaveLength(0)
  await press('Check for subdepartments')
  await until(() => !!item(descendant.name))
  expect(childReads()).toHaveLength(1)
  expect(childReads()[0]?.[1]).toMatchObject({ p_container_id: branch.id, p_expected_revision: 1, p_after: null })
})

it.each(['Organization root', 'All members', 'Unassigned'] as const)(
  'exits the mobile child chooser cleanly when switching to %s',
  async (label) => {
    const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')!
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    try {
      await open('member')
      await press('Organization')
      await until(() => !!item('Change department'))
      await press('Change department')
      await until(() => !!item('Operations'))
      await press('Operations')
      await until(() => [...harness.container.querySelectorAll('h2')].some(heading => heading.textContent === 'Operations'))
      await press('Change department')
      await until(() => !!item('Show subdepartments'))
      await press('Show subdepartments')
      await until(() => !!item('Product studio') && !!item('Back'))
      await press(label)
      const headingLabel = label === 'Unassigned' ? 'Unassigned' : 'All members'
      await until(() => [...harness.container.querySelectorAll('h2')].some(heading => heading.textContent === headingLabel))
      expect(item('Change department')?.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(item('Change department'))
      expect(item('Back')).toBeUndefined()
      expect(item('Product studio')).toBeUndefined()
      await press('Change department')
      await until(() => !!item('Operations'))
      expect(item('Back')).toBeUndefined()
    } finally {
      Object.defineProperty(window, 'innerWidth', width)
    }
  },
)

it('moves the selected department through the ordinary edit contract without mixing its old and new parent branches', async () => {
  const support = { id: 'ops-support', name: 'Support Readiness', parent_id: initial.id, has_children: false }
  units.push(support)
  const newPath = Promise.withResolvers<ReturnType<typeof page>>()
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_mutate' && args.p_action === 'move') {
      version++
      units = units.map(unit => unit.id === args.p_target_id ? { ...unit, parent_id: null } : unit)
      return { data: { team_id: 'team-ming', revision: version, target_id: child.id }, error: null }
    }
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === child.id && version) return newPath.promise
    if (name === 'team_org_page' && args.p_expected_revision !== null && args.p_expected_revision !== version) {
      return { data: null, error: { code: 'P0001', hint: 'version_conflict' } }
    }
    return testRpc(name, args)
  })
  await open('admin')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Show subdepartments'))
  await press('Show subdepartments')
  await until(() => !!item('Product studio'))
  await press('Product studio')
  await until(() => !!item('Support Readiness') && !!item('Move department'))
  await press('Move department')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await press('Top-level department', dialog)
  const firstWriteCall = rpc.mock.calls.length
  const afterWriteReads = () => rpc.mock.calls.slice(firstWriteCall)
    .filter(([name]) => name === 'team_org_page').map(([, args]) => [args.p_view, args.p_container_id, args.p_expected_revision])
  await press('Save', dialog)
  await until(() => !document.querySelector('[role="dialog"]') && !item('Support Readiness'))
  expect(harness.container.querySelector('[aria-current="location"]')).toBeNull()
  await until(() => afterWriteReads().length > 0)
  expect(afterWriteReads()).toEqual([['path', child.id, null]])
  const mutations = rpc.mock.calls.filter(([name]) => name === 'team_org_mutate')
  expect(mutations).toHaveLength(1)
  expect(mutations[0]?.[1]).toMatchObject({ p_action: 'move', p_target_id: child.id, p_expected_revision: 0, p_parent_or_unit_id: null })
  await act(async () => newPath.resolve(page([{ id: child.id, name: child.name, parent_id: null }])))
  await until(() => harness.container.querySelector('[aria-current="location"]')?.textContent === child.name)
  expect(item('Support Readiness')).toBeUndefined()
  expect(item('Operations')).toBeTruthy()
  expect(document.activeElement?.textContent).toBe(child.name)
  await until(() => afterWriteReads().some(([view]) => view === 'people'))
  expect(afterWriteReads()).toHaveLength(3)
  expect(afterWriteReads()).toEqual(expect.arrayContaining([
    ['path', child.id, null], ['units', null, 1], ['people', child.id, 1],
  ]))
})

it('keeps an unsaved department draft mounted during a same-revision read and requires a deliberate re-open after a newer revision', async () => {
  let pathDelay: Promise<ReturnType<typeof page>> | undefined
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === initial.id && pathDelay) return pathDelay
    return testRpc(name, args)
  })
  await open('admin')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Rename'))
  await press('Rename')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const input = dialog.querySelector<HTMLInputElement>('input')!
  await act(async () => setInput(input, 'Team planning draft'))
  expect(item('Save', dialog)?.disabled).toBe(false)

  const pending = Promise.withResolvers<ReturnType<typeof page>>()
  pathDelay = pending.promise
  let reading: Promise<void> | undefined
  await act(async () => { reading = refreshTag(WORKSPACE) })
  await until(() => dialog.textContent?.includes('Save is paused.') === true)
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(input.value).toBe('Team planning draft')
  expect(item('Save', dialog)?.disabled).toBe(true)
  expect(rpc.mock.calls.some(([name]) => name === 'team_org_mutate')).toBe(false)
  await act(async () => { pending.resolve(page([initial])); await reading })
  await until(() => item('Save', dialog)?.disabled === false)
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(input.value).toBe('Team planning draft')

  pathDelay = undefined
  version = 1
  await act(async () => { await refreshTag(WORKSPACE) })
  await until(() => dialog.querySelector('[role="alert"]')?.textContent?.includes('start the edit again') === true)
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(input.value).toBe('Team planning draft')
  expect(item('Save', dialog)?.disabled).toBe(true)
  await press('Save', dialog)
  expect(rpc.mock.calls.some(([name]) => name === 'team_org_mutate')).toBe(false)
  await press('Cancel', dialog)
  await press('Rename')
  const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(reopened).not.toBe(dialog)
  expect(reopened.querySelector('input')?.value).toBe(initial.name)
  expect(reopened.querySelector('[role="alert"]')).toBeNull()
})

it('keeps an unsaved draft after a failed passive read and requests only its exact path when Retry is pressed', async () => {
  const unavailable = { data: null, error: { code: 'NETWORK_UNAVAILABLE', message: 'fixture path temporarily unavailable' } }
  type PathReply = ReturnType<typeof page> | typeof unavailable
  let nextPath: Promise<PathReply> | undefined
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === initial.id && nextPath) return nextPath
    return testRpc(name, args)
  })
  await open('admin')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Rename'))
  await press('Rename')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const input = dialog.querySelector<HTMLInputElement>('input')!
  await act(async () => setInput(input, 'Retained draft'))
  const failed = Promise.withResolvers<PathReply>()
  nextPath = failed.promise
  let readOutsideDialog: Promise<void> | undefined
  await act(async () => { readOutsideDialog = refreshTag(WORKSPACE) })
  await until(() => dialog.textContent?.includes('Save is paused.') === true)
  await act(async () => { failed.resolve(unavailable); await readOutsideDialog })
  await until(() => dialog.querySelector('[role="alert"]')?.textContent?.includes('Your draft is still here.') === true)
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(input.value).toBe('Retained draft')
  expect(item('Save', dialog)?.disabled).toBe(true)

  const retry = Promise.withResolvers<PathReply>()
  nextPath = retry.promise
  const start = rpc.mock.calls.length
  await press('Retry', dialog)
  await until(() => dialog.textContent?.includes('Save is paused.') === true)
  const commands = () => rpc.mock.calls.slice(start).filter(([name]) => name === 'team_org_page' || name === 'team_org_mutate')
  expect(commands()).toHaveLength(1)
  expect(commands()[0]?.[0]).toBe('team_org_page')
  expect(commands()[0]?.[1]).toMatchObject({ p_view: 'path', p_container_id: initial.id, p_expected_revision: null, p_after: null })
  await act(async () => retry.resolve(page([initial])))
  await until(() => item('Save', dialog)?.disabled === false)
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(input.value).toBe('Retained draft')
  expect(commands().some(([name]) => name === 'team_org_mutate')).toBe(false)
})

it('refreshes the definitive visible directory after a root-scope placement mutation without rereading unrelated views', async () => {
  let snapshot: Omit<typeof member, 'unit_id'> & { unit_id: string | null } = member
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_mutate' && args.p_action === 'unassign') {
      version++
      snapshot = { ...snapshot, unit_id: null }
      return { data: { team_id: 'team-ming', revision: version, target_id: member.id }, error: null }
    }
    if (name === 'team_org_page' && args.p_view === 'directory') return page([snapshot])
    return testRpc(name, args)
  })
  await open('admin')
  await press('Organization')
  await until(() => !!item('Unassign'))
  await press('Unassign')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const firstWriteCall = rpc.mock.calls.length
  await press('Save', dialog)
  await until(() => !document.querySelector('[role="dialog"]') && !item('Unassign') && !!item('Assign department'))
  const post = rpc.mock.calls.slice(firstWriteCall).filter(([name]) => name === 'team_org_page')
  expect(post.map(([, args]) => args.p_view).sort()).toEqual(['directory', 'units'])
  expect(post.every(([, args]) => args.p_after === null)).toBe(true)
  expect(harness.container.textContent).toContain('林晓')
})

it.each([
  ['different last department', [{ id: 'wrong', parent_id: null, name: 'Unrelated breadcrumb' }]],
  ['disconnected parent chain', [
    { id: 'wrong', parent_id: null, name: 'Unrelated breadcrumb' },
    { id: initial.id, parent_id: 'not-in-path', name: initial.name },
  ]],
] as const)('rejects a malformed canonical path with %s before publishing breadcrumbs, then recovers with the requested path', async (_label, wrong) => {
  let coherent = false
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === initial.id) return page(coherent ? [initial] : [...wrong])
    return testRpc(name, args)
  })
  await open('member')
  await press('Organization')
  await until(() => !!item('Operations'))
  await press('Operations')
  await until(() => !!item('Retry'))
  expect(harness.container.textContent).not.toContain('Unrelated breadcrumb')
  expect(harness.container.querySelector('nav[aria-label="Department path"]')).toBeNull()
  expect(rpc.mock.calls.some(([, args]) => args.p_view === 'people' && args.p_container_id === initial.id)).toBe(false)
  coherent = true
  await press('Retry')
  await until(() => harness.container.querySelector('nav[aria-label="Department path"]')?.textContent?.includes(initial.name) === true)
  expect(harness.container.textContent).not.toContain('Unrelated breadcrumb')
})

it('observes the canonical path without notifying React while rendering a different workspace component', async () => {
  const errors = vi.spyOn(console, 'error') // Keep logging behavior while recording the exact React diagnostic.
  const path = Promise.withResolvers<ReturnType<typeof page>>()
  rpc.mockImplementation((name, args) => {
    if (name === 'team_org_page' && args.p_view === 'path' && args.p_container_id === initial.id) return path.promise
    return testRpc(name, args)
  })
  try {
    await open('member')
    await press('Organization')
    await until(() => !!item('Operations'))
    await press('Operations')
    await until(() => rpc.mock.calls.some(([, args]) => args.p_view === 'path' && args.p_container_id === initial.id))
    expect(rpc.mock.calls.some(([, args]) => args.p_view === 'people' && args.p_container_id === initial.id)).toBe(false)
    await act(async () => path.resolve(page([initial])))
    await until(() => !!item('Show subdepartments') &&
      rpc.mock.calls.some(([, args]) => args.p_view === 'people' && args.p_container_id === initial.id))
    await press('Show subdepartments')
    await until(() => !!item('Product studio'))
    const crossRender = errors.mock.calls.map(parts => parts.join(' ')).filter(message =>
      message.includes('Cannot update a component') && message.includes('TeamWorkspaceOrganization'))
    expect(crossRender).toEqual([])
  } finally {
    errors.mockRestore()
  }
})

it('does not turn an unavailable organization backend into an empty department list or break older credit controls', async () => {
  rpc.mockReturnValue(missing)
  await open('member')
  await press('Organization')
  await until(() => harness.container.textContent?.includes('not enabled on the current server') === true)
  expect(harness.container.textContent).not.toContain('No departments')
  await press('Seats & credits')
  await until(() => !!harness.container.querySelector('.gg-team-balance'))
})

it('drills from one authorized overview response into exactly one room', async () => {
  await open('member')
  await press('Recent activity')
  await until(() => !!harness.container.querySelector('time'))
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_activity_overview')).toHaveLength(1)
  expect(rpc.mock.calls.some(([name]) => name === 'team_agent_room_activity')).toBe(false)
  const event = harness.container.querySelector<HTMLButtonElement>('.gg-team-workspace-list button')!
  await act(async () => { event.click() })
  await until(() => harness.container.textContent?.includes('Current group: Delivery') === true)
  await until(() => harness.container.querySelectorAll('time').length === 2)
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity').map(([, args]) => args.p_room_id)).toEqual(['group-h1'])
})

it('drops old administrator controls and audit after the account session proves a role downgrade', async () => {
  await open('admin')
  await press('Organization')
  await until(() => !!item('Create department'))
  await press('Create department')
  expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  teamApiDouble.current = mockTeamApi('member')
  await act(async () => { await refreshTag(TEAM) })
  await until(() => !document.querySelector('[role="dialog"]'))
  await press('Organization')
  expect(item('Create department')).toBeUndefined()
  await press('Governance')
  await until(() => harness.container.textContent?.includes('Official models for this account') === true)
  expect(harness.container.textContent).not.toContain('Organization audit')
})

it('does not select or read groups hidden on this device', async () => {
  await open('member', true)
  await press('Agents & activity')
  await until(() => !!kiteButton())
  const agent = kiteButton()!
  await act(async () => { agent.click() })
  await until(() => !!harness.container.querySelector('time'))
  expect(item('Planning')).toBeUndefined()
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity').map(([, args]) => args.p_room_id)).toEqual(['group-h1'])
})

it('a definite group-seat revocation drops open activity without waiting for a network answer', async () => {
  await open('member')
  await press('Agents & activity')
  await until(() => !!kiteButton())
  const agent = kiteButton()!
  await act(async () => { agent.click() })
  await until(() => !!item('Delivery'))
  await press('Delivery')
  await until(() => !!harness.container.querySelector('time'))
  await act(async () => {
    for (const listen of [...rosterListeners]) listen([{ revision: '12', event: 'chat_members_changed',
      payload: { chat_id: 'group-h1', user_id: teamUser.id, kind: 'roster', tombstone: true } }])
  })
  expect(harness.container.querySelector('time')).toBeNull()
  expect(harness.container.textContent).toContain('Group or Agent access changed')
  expect(rpc.mock.calls.filter(([name]) => name === 'team_agent_room_activity')).toHaveLength(1)
})


it('commits one debounced Agent search after IME composition without moving the input or transferring a cursor', async () => {
  rpc.mockImplementation((name, args) => {
    if (name !== 'team_agents_page') return testRpc(name, args)
    return page([{ id: 'agent-11', name: 'Kite', avatar: null, owner_id: member.id, owner_name: member.name, unit_id: member.unit_id }],
      { next_cursor: args.p_cursor || args.p_query ? null : 'source-next' })
  })
  await open('member')
  await press('Agents & activity')
  await until(() => !!item('Next'))
  await press('Next')
  await until(() => harness.container.textContent?.includes('Page 2') === true)
  const input = harness.container.querySelector<HTMLInputElement>('input[aria-label="Search by the start of an Agent name"]')!
  const searches = () => rpc.mock.calls.filter(([name]) => name === 'team_agents_page').map(([, args]) => [args.p_query, args.p_cursor])
  const count = searches().length
  input.focus()
  await act(async () => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    setInput(input, 'feng')
    await new Promise(resolve => setTimeout(resolve, 300))
  })
  expect(searches()).toHaveLength(count)
  await act(async () => {
    setInput(input, '风')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '风' }))
    setInput(input, '风筝')
  })
  await until(() => searches().some(([query]) => query === '风筝'))
  expect(searches().slice(count)).toEqual([['风筝', undefined]])
  expect(document.activeElement).toBe(input)
  expect(input.isConnected).toBe(true)
})


it('reads one root list and one directory page when their revisions first settle', async () => {
  await open('member')
  await press('Organization')
  await until(() => !!item('Operations') && harness.container.textContent?.includes('林晓') === true)
  const reads = rpc.mock.calls.filter(([name]) => name === 'team_org_page').map(([, args]) => args.p_view)
  expect(reads.sort()).toEqual(['directory', 'units'])
})

it('recovers two organization cursors after a normal remote update without showing stale rows', async () => {
  rpc.mockImplementation((name, args) => {
    if (name !== 'team_org_page') return testRpc(name, args)
    if (args.p_after && version > 0) return { data: null, error: { code: 'P0001', hint: 'invalid_cursor' } }
    if (args.p_view === 'units') return page([{ ...initial, name: args.p_after ? 'Unit on second page' : version ? 'Updated operations' : initial.name }],
      { next_cursor: args.p_after || version ? null : 'unit-next' })
    return page([{ ...member, name: args.p_after ? 'Member on second page' : version ? 'Updated member' : member.name }],
      { next_cursor: args.p_after || version ? null : 'people-next' })
  })
  await open('member')
  await press('Organization')
  await until(() => harness.container.querySelectorAll('.gg-team-workspace-panel').length === 2)
  const [department, directory] = [...harness.container.querySelectorAll<HTMLElement>('.gg-team-workspace-panel')]
  await until(() => !!item('Next', department) && !!item('Next', directory))
  await press('Next', department)
  await press('Next', directory)
  await until(() => !!item('Unit on second page', department) && directory!.textContent?.includes('Member on second page') === true)
  version = 1
  await act(async () => { await refreshTag(WORKSPACE) })
  await until(() => !!item('Updated operations', department) && !!item('Retry', directory))
  expect(department!.textContent).not.toContain('Unit on second page')
  expect(directory!.textContent).not.toContain('Member on second page')
  await press('Retry', directory)
  await until(() => !!item('Updated operations', department) && directory!.textContent?.includes('Updated member') === true)
})


async function chooseDelivery() {
  await open('member')
  await press('Agents & activity')
  await until(() => !!kiteButton())
  await act(async () => { kiteButton()!.click() })
  await until(() => !!item('Delivery'))
  await press('Delivery')
  await until(() => item('Open group')?.disabled === false)
}

function receiveGroupLink() {
  const delivered = vi.fn()
  const handler = (event: Event) => {
    const request = (event as CustomEvent<LinkNavigation>).detail
    event.preventDefault()
    delivered(request.target)
    request.resolve?.(undefined)
  }
  window.addEventListener(OPEN_LINK_TARGET, handler)
  return { delivered, stop: () => window.removeEventListener(OPEN_LINK_TARGET, handler) }
}

it('opens the selected ordinary group once after an explicit action, even when its eligible activity is empty', async () => {
  const visibleEmpty = page([], { room_id: 'group-h1', agent_id: 'agent-11', source: 'shared_posts' })
  let complete!: (value: typeof visibleEmpty) => void
  const check = new Promise<typeof visibleEmpty>(resolve => { complete = resolve })
  rpc.mockImplementation((name, args) => name === 'team_agent_room_activity' ? (args.p_limit === 1 ? check : visibleEmpty) : testRpc(name, args))
  const link = receiveGroupLink()
  try {
    await chooseDelivery()
    expect(harness.container.textContent).toContain('No shared Agent posts are visible')
    expect(link.delivered).not.toHaveBeenCalled()
    const button = item('Open group')!
    button.focus()
    await act(async () => { button.click(); button.click() })
    await until(() => rpc.mock.calls.some(([name, args]) => name === 'team_agent_room_activity' && args.p_limit === 1))
    expect(link.delivered).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await act(async () => { complete(visibleEmpty); await check })
    await until(() => link.delivered.mock.calls.length === 1)
    expect(link.delivered.mock.calls).toEqual([[{ kind: 'chat', chatId: 'group-h1' }]])
    expect(rpc.mock.calls.filter(([name, args]) => name === 'team_agent_room_activity' && args.p_limit === 1)
      .map(([, args]) => [args.p_room_id, args.p_agent_id])).toEqual([['group-h1', 'agent-11']])
  } finally {
    link.stop()
  }
})

it('keeps the chosen group visible and the Open group button retryable on an ordinary transport failure', async () => {
  let waits = 0
  rpc.mockImplementation((name, args) => {
    if (name === 'team_agent_room_activity' && args.p_limit === 1 && waits++ === 0)
      return { data: null, error: { code: 'NETWORK_UNAVAILABLE', message: 'fixture transport unavailable' } }
    return testRpc(name, args)
  })
  const link = receiveGroupLink()
  try {
    await chooseDelivery()
    const button = item('Open group')!
    button.focus()
    await press('Open group')
    await until(() => harness.container.textContent?.includes('Could not open the group') === true)
    expect(harness.container.textContent).toContain('Current group: Delivery')
    expect(document.activeElement).toBe(button)
    expect(link.delivered).not.toHaveBeenCalled()
    await press('Open group')
    await until(() => link.delivered.mock.calls.length === 1)
    expect(waits).toBe(2)
  } finally {
    link.stop()
  }
})


async function openCapEditor(api: ReturnType<typeof mockTeamApi>) {
  await open('admin', false, api)
  await press('Governance')
  await waitUntil('Governance cap entry', () => !!item('Review member caps'))
  await press('Review member caps')
  const heading = harness.container.querySelector<HTMLElement>('.gg-team-members [role="heading"]')!
  await waitUntil('focus lands at the active member heading', () => document.activeElement === heading)
  return openExistingSeat()
}

async function clickSeatEdit() {
  const management = () => harness.container.querySelector<HTMLButtonElement>('button[aria-label="Manage 林晓"]')
  await waitUntil('authorized member trigger appears', () => !!management())
  const opened = management()!
  await act(async () => {
    opened.focus()
    opened.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
  })
  await waitUntil('same seat menu has an edit item', () => !![...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === 'Set member cap'))
  const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === 'Set member cap')!
  await act(async () => { edit.click() })
  return opened
}

async function openExistingSeat() {
  const opened = await clickSeatEdit()
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  await waitUntil('member cap dialog input appears', () => !!dialog()?.querySelector('input'))
  return { dialog, input: dialog()!.querySelector<HTMLInputElement>('input')!, trigger: opened }
}

it('presents an exact cap receipt and an independently observed match, without sending an unchanged or duplicate save', async () => {
  const api = mockTeamApi('admin')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const setCaps = vi.fn(async (...args: Parameters<typeof api.setCaps>) => { await pending; return api.setCaps(...args) })
  const h = await openCapEditor({ ...api, setCaps })
  expect(h.dialog()!.textContent).toContain('635812')
  expect(item('Save', h.dialog()!)?.disabled).toBe(true)
  await act(async () => setInput(h.input, '0'))
  const save = item('Save', h.dialog()!)!
  await act(async () => { save.click(); save.click(); pressBack() })
  expect(setCaps.mock.calls).toHaveLength(1)
  expect(h.dialog()).toBeTruthy()
  expect(setCaps.mock.calls[0]![0]).toEqual([{ member_id: 'member-lin', expected_revision: 17, cap_credits: '0' }])
  await act(async () => { release(); await pending })
  await waitUntil('fresh same-page cap check matches exact receipt', () => h.dialog()?.textContent?.includes('Matches at last check') === true)
  expect(h.dialog()!.textContent).toContain('Financial revision 18')
  expect(setCaps.mock.calls).toHaveLength(1)
  await press('Check current policy', h.dialog()!)
  await waitUntil('fresh same-page cap check matches exact receipt', () => h.dialog()?.textContent?.includes('Matches at last check') === true)
  expect(setCaps.mock.calls).toHaveLength(1)
  await act(async () => { pressBack() })
  await until(() => !h.dialog())
  await waitUntil('closing cap returns focus to the same seat', () => document.activeElement === h.trigger)
  await press('Back to Governance')
  await until(() => document.activeElement === item('Review member caps'))
})

it('does not turn a matching fresh cap into an acknowledgement after the save response was lost', async () => {
  const api = mockTeamApi('admin')
  const setCaps = vi.fn(async (...args: Parameters<typeof api.setCaps>) => {
    await api.setCaps(...args)
    throw new TeamApiError('dependency_unavailable', 503)
  })
  const h = await openCapEditor({ ...api, setCaps })
  await act(async () => setInput(h.input, '0'))
  await press('Save', h.dialog()!)
  await until(() => h.dialog()?.textContent?.includes('This does not confirm this save') === true)
  expect(h.dialog()!.textContent).toContain('Save outcome unknown')
  expect(h.dialog()!.textContent).not.toContain('Matches at last check')
  expect(item('Save', h.dialog()!)).toBeUndefined()
  await press('Check current policy', h.dialog()!)
  await until(() => h.dialog()?.textContent?.includes('This does not confirm this save') === true)
  expect(setCaps.mock.calls).toHaveLength(1)
})

it('preserves the exact decimal receipt and retries only a deliberately requested policy read after one failed GET', async () => {
  const api = mockTeamApi('admin')
  let failNext = false, holdNext = false, resolveCheck!: () => void
  const held = new Promise<void>(resolve => { resolveCheck = resolve })
  const directorySummary = vi.fn(async (...args: Parameters<typeof api.directorySummary>) => {
    if (failNext) { failNext = false; throw new TeamApiError('dependency_unavailable', 503) }
    if (holdNext) { holdNext = false; await held }
    return api.directorySummary(...args)
  })
  const members = vi.fn(api.members)
  const setCaps = vi.fn(async (...args: Parameters<typeof api.setCaps>) => {
    const result = await api.setCaps(...args)
    failNext = true
    return result
  })
  const h = await openCapEditor({ ...api, directorySummary, members, setCaps })
  const originalReads = directorySummary.mock.calls.length, originalRosterReads = members.mock.calls.length
  await act(async () => setInput(h.input, '1.00000001'))
  await press('Save', h.dialog()!)
  await waitUntil('one failed policy read is explicit', () => h.dialog()?.textContent?.includes('Saved; current state not yet verified') === true)
  expect(h.dialog()!.textContent).toContain('Saved cap: 1.00000001 credits')
  expect(directorySummary.mock.calls).toHaveLength(originalReads + 1)
  expect(members.mock.calls).toHaveLength(originalRosterReads)
  holdNext = true
  const check = item('Check current policy', h.dialog()!)!
  await act(async () => { check.click(); check.click() })
  await waitUntil('an explicit check made one read', () => directorySummary.mock.calls.length === originalReads + 2)
  await act(async () => { resolveCheck(); await held })
  await waitUntil('the current policy was checked once', () => h.dialog()?.textContent?.includes('Matches at last check') === true)
  expect(directorySummary.mock.calls).toHaveLength(originalReads + 2)
  expect(members.mock.calls).toHaveLength(originalRosterReads)
  expect(setCaps.mock.calls).toHaveLength(1)
})


it.each([true, false])('keeps the cap watermark across Settings navigation and requires a coherent edit read (initially contradictory=%s)', async initiallyContradictory => {
  const api = mockTeamApi('admin')
  let contradictory = false
  const directorySummary = vi.fn(async (...args: Parameters<typeof api.directorySummary>) => {
    const page = await api.directorySummary(...args)
    if (!contradictory) return page
    return { ...page, members: page.members.map(row => row.id === 'member-lin' ? { ...row, cap_revision: 17 } : row) }
  })
  const setCaps = vi.fn(async (...args: Parameters<typeof api.setCaps>) => {
    const receipt = await api.setCaps(...args)
    contradictory = initiallyContradictory
    return receipt
  })
  function SwitchingSettings() {
    const [team, setTeam] = useState(true)
    return <><button onClick={() => setTeam(!team)}>{team ? 'Leave Team settings' : 'Return to Team settings'}</button>{team && <TeamPage />}</>
  }
  teamApiDouble.current = { ...api, directorySummary, setCaps }
  await renderWithAppProviders(harness, <TeamProvider user={teamUser}><TeamAccessGate><SwitchingSettings /></TeamAccessGate></TeamProvider>, { auth: teamUser })
  const h = await openExistingSeat()
  await act(async () => setInput(h.input, '0'))
  await press('Save', h.dialog()!)
  const expectedCheck = initiallyContradictory ? 'Saved; current state not yet verified' : 'Matches at last check'
  await waitUntil('the selected-page observation is correctly classified',
    () => h.dialog()?.textContent?.includes(expectedCheck) === true)
  expect(h.dialog()!.textContent).toContain('Financial revision 18')
  contradictory = true
  await act(async () => pressBack())
  await waitUntil('cap editor closes', () => !h.dialog())
  await press('Leave Team settings')
  await press('Return to Team settings')
  await clickSeatEdit()
  await waitUntil('reopening required the failed current-policy check', () => harness.container.textContent?.includes('Current policy not yet verified') === true)
  expect(h.dialog()).toBeNull()
  expect(setCaps.mock.calls).toHaveLength(1)
  contradictory = false
  const fresh = await openExistingSeat()
  expect(fresh.input.value).toBe('0')
  expect(setCaps.mock.calls).toHaveLength(1)
})
