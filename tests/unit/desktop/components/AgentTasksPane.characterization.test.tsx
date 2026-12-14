// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentTasksPane } from '@/components/agentsettings/AgentTasksPane'
import type { AgentScheduledTask } from '@/lib/agentScheduledTasks'
import { i18n } from '@/i18n'
import '@/i18n/registerAgentsCatalog'
import { clickElement, contactWithProfile, createReactHarness, renderWithAppProviders, selectValue } from '../../../support/testHarness'

const service = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  setEnabled: vi.fn(),
  remove: vi.fn(),
}))
vi.mock('@/lib/agentScheduledTasks', () => ({ agentScheduledTaskService: service }))

const owner = 'scheduled-task-owner'
const agent = (id: string) => contactWithProfile({ id, type: 'agent', owner_user_id: owner })
const session = (agentUserId: string): AgentScheduledTask => ({
  id: 'scheduled-task',
  agentUserId,
  ownerUserId: owner,
  chatId: 'agent-dm',
  title: null,
  prompt: 'Summarize new tickets',
  intervalSeconds: 3600,
  enabled: true,
  nextRunAt: null,
  lastRunAt: null,
  createdAt: '2026-11-28T12:00:00.000Z',
})

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetAllMocks()
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

const element = <T extends HTMLElement>(name: string) => harness.container.querySelector<T>(`[data-testid="agent-task-${name}"]`)
const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check() })
const typePrompt = (value: string) => act(async () => {
  const input = element<HTMLTextAreaElement>('prompt')!
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

it('keeps whitespace-only drafts unsent and refreshes the list after creating a valid task', async () => {
  const id = 'create-test-agent'
  const created = { ...session(id), intervalSeconds: 1800 }
  service.list.mockResolvedValueOnce([]).mockResolvedValue([created])
  service.create.mockResolvedValue(created)
  await renderWithAppProviders(harness, <AgentTasksPane agent={agent(id)} />, { auth: { id: owner } })
  await settled(() => expect(service.list).toHaveBeenCalledWith(id, expect.any(AbortSignal)))
  await clickElement(element('add')!)
  await typePrompt('   ')
  expect(element<HTMLButtonElement>('save')!.disabled).toBe(true)
  await clickElement(element('save')!)
  expect(service.create).not.toHaveBeenCalled()

  await typePrompt('  Summarize new tickets  ')
  await selectValue(element<HTMLSelectElement>('interval')!, '1800')
  await clickElement(element('save')!)
  expect(service.create).toHaveBeenCalledExactlyOnceWith({ agentUserId: id, ownerUserId: owner, prompt: '  Summarize new tickets  ', intervalSeconds: 1800 })
  await settled(() => expect(element('row')?.textContent).toContain(created.prompt))
  expect(element('prompt')).toBeNull()
})

it('rolls back an optimistic pause that the service refused', async () => {
  using warnings = vi.spyOn(console, 'warn')
  const id = 'pause-test-agent'
  service.list.mockResolvedValue([session(id)])
  const pending = Promise.withResolvers<void>()
  service.setEnabled.mockReturnValue(pending.promise)
  await renderWithAppProviders(harness, <AgentTasksPane agent={agent(id)} />, { auth: { id: owner } })
  const toggle = () => element<HTMLButtonElement>('toggle')
  const pause = i18n.t('agents:settings.tasks.pause')
  const enable = i18n.t('agents:settings.tasks.enable')
  await settled(() => expect(toggle()?.textContent).toBe(pause))
  await clickElement(toggle()!)
  expect(service.setEnabled).toHaveBeenCalledExactlyOnceWith('scheduled-task', false)
  expect(toggle()?.textContent).toBe(enable)

  await act(async () => pending.reject(Object.assign(new Error('Could not save task'), { code: 'EIO' })))
  expect(toggle()?.textContent).toBe(pause)
  expect(harness.container.textContent).toContain('操作失败')
  expect(harness.container.textContent).not.toContain('Could not save task')
  expect(warnings).toHaveBeenCalledWith('[agents/tasks-operationFailed] operation failed', { name: 'Error', code: 'EIO' })
})

it('keeps task controls from submitting an enclosing form and removes only the selected row', async () => {
  const id = 'remove-test-agent'
  service.list.mockResolvedValue([session(id), { ...session(id), id: 'other', prompt: 'Keep this one' }])
  service.remove.mockResolvedValue(undefined)
  await renderWithAppProviders(harness, <AgentTasksPane agent={agent(id)} />, { auth: { id: owner } })
  await settled(() => expect(element('row')).not.toBeNull())
  await clickElement(element('add')!)
  expect(['add', 'save', 'toggle', 'delete'].map(name => element<HTMLButtonElement>(name)?.type)).toEqual(Array(4).fill('button'))
  await clickElement(element('delete')!)
  expect(service.remove).toHaveBeenCalledExactlyOnceWith('scheduled-task')
  await settled(() => expect(element('row')?.textContent).toContain('Keep this one'))
})
