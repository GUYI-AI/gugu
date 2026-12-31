// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { readPhoneAgentRetirement } from '../../../apps/desktop/src/lib/devices/phoneAgentsOffered'
import { phoneSessionMarkdown } from '../../../apps/desktop/src/mobile/local-agent/phoneSessionExport'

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
