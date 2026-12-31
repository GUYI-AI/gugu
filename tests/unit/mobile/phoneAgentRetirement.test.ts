// @vitest-environment jsdom
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { readPhoneAgentRetirement, usePhoneAgentRetirement } from '../../../apps/desktop/src/lib/devices/phoneAgentsOffered'
import { createReactHarness } from '../../support/testHarness'
import { phoneSessionMarkdown } from '../../../apps/desktop/src/mobile/local-agent/phoneSessionExport'

const capabilities = vi.hoisted(() => ({ refresh: vi.fn(), named: new Set<string>() }))
vi.mock('@/lib/installationCapabilities', async original => ({ ...await original<typeof import('@/lib/installationCapabilities')>(),
  refreshCapabilities: capabilities.refresh, useCapabilitySet: () => capabilities.named }))

const read = (...names: string[]) => readPhoneAgentRetirement(new Set(names))

it('retires only where the installation says so', () => {
  expect(read('platform_models', 'billing')).toBeNull()
  expect(read('phone_agents_end_20270130')).toEqual({ endsOn: new Date(2027, 0, 30), stopped: false })
  expect(read('phone_agents_end_20270130', 'phone_agents_stopped')).toEqual({ endsOn: new Date(2027, 0, 30), stopped: true })
  expect(read('phone_agents_stopped')).toEqual({ endsOn: null, stopped: true })
})

it('exports what was said, without the work between', () => {
  const turns = [{ id: 't1', seq: 0, initiator: 'user', items: [
    { kind: 'message', id: 'm1', seq: 0, role: 'user', text: '整理一下', attachments: [{ id: 'a', name: '销售.csv', mimeType: 'text/csv' }] },
    { kind: 'thinking', id: 'k', seq: 1, text: 'hidden' },
    { kind: 'message', id: 'm2', seq: 2, role: 'assistant', text: '整理好了。' },
  ] }] as unknown as TranscriptTurn[]
  expect(phoneSessionMarkdown('小助手', turns, '我')).toBe('# 小助手\n\n## 我\n\n整理一下\n\n- 📎 销售.csv\n\n## 小助手\n\n整理好了。\n')
})

it('takes what the agent sent as said, and leaves out a send that failed', () => {
  const send = (id: string, tool: string, input: object, output: object, status = 'done') => ({ kind: 'mcp-tool-call', id, seq: 0, toolCallId: id,
    server: 'gugu', tool, status, rawInput: JSON.stringify(input), rawOutput: JSON.stringify(output) })
  const sent = (n: number) => ({ message_id: `00000000-0000-4000-8000-00000000000${n}` })
  const turns = [{ id: 't1', seq: 0, initiator: 'user', items: [
    { kind: 'message', id: 'm1', seq: 0, role: 'user', text: '回一下群里' },
    send('s1', 'message_send', { chat_id: 'g', text: '群里收到。' }, sent(1)),
    send('s2', 'session_message', { to: ['session:x'], text: '交给你了。' }, { recipients: [{ ...sent(2), status: 'queued' }] }),
    send('s3', 'message_send', { chat_id: 'g', text: '没发出去' }, { isError: true }, 'error'),
    send('s4', 'message_send', { chat_id: 'g', text: '见附件', file_path: '/x/报表.csv' }, { ...sent(3), file_name: '报表.csv' }),
    send('s5', 'message_history', { chat_id: 'g' }, {}),
  ] }] as unknown as TranscriptTurn[]
  expect(phoneSessionMarkdown('小助手', turns, '我')).toBe(
    '# 小助手\n\n## 我\n\n回一下群里\n\n## 小助手\n\n群里收到。\n\n## 小助手\n\n交给你了。\n\n## 小助手\n\n见附件\n\n- 📎 报表.csv\n')
})

it('asks the installation again as the app comes back to the front', async () => {
  const harness = createReactHarness()
  const Surface = () => { usePhoneAgentRetirement(); return null }
  await harness.render(createElement(Surface))
  expect(capabilities.refresh).not.toHaveBeenCalled()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(capabilities.refresh).toHaveBeenCalledTimes(1)
  harness.cleanup()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(capabilities.refresh).toHaveBeenCalledTimes(1)
})
