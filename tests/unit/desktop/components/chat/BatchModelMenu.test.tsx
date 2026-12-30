// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { BatchModelMenu } from '@/components/chat/selection/BatchModelMenu'

const read = vi.hoisted(() => vi.fn())
const directory = vi.hoisted(() => ({ devices: [] as object[], profilesById: {} as Record<string, { device_id: string }> }))
vi.mock('@/components/chat/selection/batchAgentModels', () => ({ readBatchModelMenu: read, setBatchModel: vi.fn() }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => directory }))
vi.mock('@/store/chatContext', () => ({ useChatStore: () => directory }))
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const agent = (id: string) => ({ id, name: id, deviceId: 'd', via: 'local' as const })

it('says why a group has no model to pick, never opening an empty box', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const [ada, bo, cy] = [agent('Ada'), agent('Bo'), agent('Cy')]
  read.mockResolvedValue({ unread: [], groups: [
    { agentType: 'codex', agents: [ada], choices: [], signedOut: [ada] },
    { agentType: 'claude', agents: [bo, cy], choices: [], signedOut: [] },
  ] })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<BatchModelMenu agents={[ada, bo, cy]} disabled={false} trigger={<button type="button">models</button>} />))
  await act(async () => document.querySelector('button')!.click())
  const menu = document.querySelector('[data-testid="conversation-batch-model-menu"]')!
  expect(menu.textContent).toMatch(/Ada.*(登录|signed in)/)
  expect(menu.textContent).toMatch(/没有都能用的模型|No model all of them can use/)
  await act(async () => root.unmount())
})

it('asks each agent’s machine the way it answers: this computer, another one, a phone’s task host', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  directory.devices = [{ device_id: 'here', is_current_device: true, capabilities: {} }, { device_id: 'there', capabilities: {} },
    { device_id: 'pocket', capabilities: { host_kind: 'phone' } }]
  directory.profilesById = { Ada: { device_id: 'here' }, Bo: { device_id: 'there' }, Cy: { device_id: 'pocket' } }
  read.mockReset().mockResolvedValue({ unread: [], groups: [] })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<BatchModelMenu agents={[agent('Ada'), agent('Bo'), agent('Cy')]} disabled={false} trigger={<button type="button">pick</button>} />))
  await act(async () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'pick')!.click())
  expect((read.mock.calls[0]![0] as { via: string }[]).map((one) => one.via)).toEqual(['local', 'machine', 'phone'])
  await act(async () => root.unmount())
})

it('reviews just the selected model family before changing group agents', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { setBatchModel } = await import('@/components/chat/selection/batchAgentModels')
  const apply = vi.mocked(setBatchModel).mockReset().mockResolvedValue([])
  const [ada, bo, cy] = [agent('Ada'), agent('Bo'), agent('Cy')]
  directory.profilesById = { Ada: { device_id: 'd' }, Bo: { device_id: 'd' }, Cy: { device_id: 'd' } }
  const choice = { id: 'picked', name: 'Review this model', selection: { source: 'byok', modelId: 'picked' } }
  read.mockReset().mockResolvedValue({ unread: [cy], groups: [
    { agentType: 'codex', agents: [ada], choices: [choice], signedOut: [] },
    { agentType: 'claude-code', agents: [bo], choices: [], signedOut: [] },
  ] })
  const setChange = vi.fn()
  const scope = new Map([['Ada', { agentId: 'Ada', title: 'Ada', time: 1, sessionId: 's-ada', lit: false, unread: false,
    home: { chatId: 'design', name: 'Design' }, open: vi.fn(), otherGroups: ['Research'] }]])
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await act(async () => root.render(<BatchModelMenu agents={[ada, bo, cy]} disabled={false}
      review={{ scope, agentOnly: true, setChange }} trigger={<button type="button">Choose</button>} />))
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Choose')!.click())
    const list = document.querySelector('[data-testid="conversation-batch-model-menu"]')!
    expect(list.textContent).toContain('Research')
    await act(async () => Array.from(list.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find(item => item.textContent?.includes(choice.name))!.click())
    expect(setChange).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
    const proposal = setChange.mock.calls[0]![0]
    expect(proposal.targets).toEqual([ada])
    await act(async () => { await proposal.apply() })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith([ada], choice.selection)
  } finally {
    await act(async () => root.unmount())
  }
})
