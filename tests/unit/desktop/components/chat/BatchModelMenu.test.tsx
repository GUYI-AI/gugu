// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { BatchModelMenu } from '@/components/chat/selection/BatchModelMenu'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/components/chat/selection/batchAgentModels', () => ({ readBatchModelMenu: read, setBatchModel: vi.fn() }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/store/chatContext', () => ({ useChatStore: () => ({ profilesById: {} }) }))
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const agent = (id: string) => ({ id, name: id, deviceId: 'd', local: true })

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
