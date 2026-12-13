// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountRevisionEvent } from '@/lib/account/accountEvents'
import type { AccountRevisionListener } from '@/lib/account/accountLog'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const state = vi.hoisted(() => ({ current: 1 }))
const readMetadata = vi.hoisted(() => vi.fn(async (id: string) => ({
  status: 'ready' as const,
  revision: { source: 'managed-object' as const, item_id: id, file_name: 'notes.txt', content_type: 'text/plain', size_bytes: state.current, sha256: 'a'.repeat(64) },
})))
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), fileMetadata: readMetadata }))
vi.mock('@/platform', async original => ({ ...await original<object>(), platform: { capabilities: { agentRuntime: false } } }))
const { useAppWorkspaceRevisions } = await import('@/components/appBundle/useAppWorkspaceRevisions')
const { chatFileMetadata } = await import('@/lib/fileMetadataReplica')
const { useReplica } = await import('@/lib/replica')
function PreviewReadings() {
  useAppWorkspaceRevisions()
  const changed = useReplica(chatFileMetadata, ['f1'])
  const unrelated = useReplica(chatFileMetadata, ['f2'])
  return createElement('output', null, [changed, unrelated].map(reading => reading.state === 'value' && reading.value.status === 'ready' ? reading.value.revision.size_bytes : '?').join(','))
}
const harness = createReactHarness()
afterEach(() => { if (harness.container.isConnected) harness.cleanup() })
it('the existing workspace event refreshes the changed file\'s readings without touching other files', async () => {
  const listeners = new Map<string, AccountRevisionListener>()
  const subscribeAccountRevision = vi.fn((event: AccountRevisionEvent | readonly AccountRevisionEvent[], listener: AccountRevisionListener) => {
    const events = typeof event === 'string' ? [event] : event
    for (const name of events) listeners.set(name, listener)
    return () => { for (const name of events) listeners.delete(name) }
  })
  await renderWithAppProviders(harness, createElement(PreviewReadings), { chat: { subscribeAccountRevision } })
  await vi.waitFor(() => expect(harness.container.textContent).toBe('1,1'))
  state.current = 3
  await act(async () => {
    await listeners.get('workspace_changed')!([{ event: 'workspace_changed', revision: '2', payload: { chat_id: 'chat1', entity_id: 'f1', tombstone: false } }])
  })
  await vi.waitFor(() => expect(harness.container.textContent).toBe('3,1'))
  expect(readMetadata.mock.calls.filter(([id]) => id === 'f1')).toHaveLength(2)
  expect(readMetadata.mock.calls.filter(([id]) => id === 'f2')).toHaveLength(1)
  harness.cleanup()
  expect(listeners.size).toBe(0)
})
