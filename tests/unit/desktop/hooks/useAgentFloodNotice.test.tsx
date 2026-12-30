// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const keys = vi.hoisted(() => [] as unknown[])
const refresh = vi.hoisted(() => vi.fn())
vi.mock('@/lib/replica', () => ({ useReplica: (_replica: unknown, key: unknown) => { keys.push(key); return { state: 'unknown' } } }))
vi.mock('@/lib/agentFloodAdjustments', () => ({ agentFloodNotice: { refresh } }))

import { useAgentFloodNotice } from '@/hooks/useAgentFloodNotice'

const system = (id: string, marker: string | null) => ({ id, content_type: 'system' as const, sender_user_id: null, client_message_id: marker })
const text = { id: 't', content_type: 'text' as const, sender_user_id: 'u', client_message_id: null }
type Rows = NonNullable<Parameters<typeof useAgentFloodNotice>[1]>
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function Probe({ messages }: { messages: Rows }) {
  useAgentFloodNotice('c', messages)
  return null
}
const mount = () => {
  const root = createRoot(document.createElement('div'))
  return (messages: Rows) => act(() => root.render(<Probe messages={messages} />))
}
const read = (messages: Rows) => {
  mount()(messages)
  return keys.at(-1)
}

describe('the agent-flood ledger is read only for a row it can act on', () => {
  beforeEach(() => { keys.length = 0; refresh.mockClear() })

  it('is not read for a line with no system row, or only rows of another kind', () => {
    expect(read([text])).toBeNull()
    expect(read([system('j', 'member-joined:j:u1'), text])).toBeNull()
  })

  it('is read for a flood notice, and for a system row of no known kind', () => {
    expect(read([system('f', 'agent-flood:f'), system('j', 'member-joined:j:u1')])).toEqual(['c'])
    expect(read([system('old', null)])).toEqual(['c'])
    expect(refresh).not.toHaveBeenCalled()
  })

  it('asks again when a later such row lands', () => {
    const render = mount()
    render([system('a', null)])
    render([system('a', null), system('b', 'agent-flood:b')])
    expect(refresh).toHaveBeenCalledWith('c')
  })
})
