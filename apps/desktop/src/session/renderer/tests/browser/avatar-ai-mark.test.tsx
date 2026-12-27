import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { Avatar, TopicMark } from '@/components/Avatar'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import '@/styles/tokens.css'

const declared = vi.hoisted(() => ({ value: false }))
vi.mock('@/lib/installationCapabilities', async original => ({
  ...await original<object>(), useCapability: (name: string) => name === 'ai_content_label' && declared.value,
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); declared.value = false })

const faces = <div style={{ display: 'flex', gap: 12, padding: 12 }}>
  <Avatar name="agent" seed="a" size="sm" isAgent agentStatus="error" />
  <Avatar name="agent large" seed="a" size={64} isAgent />
  <Avatar name="agent inline" seed="a" size="xs" isAgent />
  <Avatar name="person" seed="p" size="md" isAgent={false} />
  <Avatar name="group" seed="g" size="md" variant="group" />
</div>
const marks = () => [...harness.container.querySelectorAll<HTMLElement>('.av-ai')]

it('draws nothing where the installation declares no label', async () => {
  await renderWithAppProviders(harness, faces)
  expect(marks()).toEqual([])
})

it('says AI生成 on agent faces large enough to read it, clear of the status mark', async () => {
  declared.value = true
  await renderWithAppProviders(harness, faces)
  expect(marks().map(mark => [mark.parentElement!.querySelector('img')!.alt, mark.textContent])).toEqual([['agent', 'AI生成'], ['agent large', 'AI生成']])
  const [mark] = marks()
  const box = mark!.getBoundingClientRect()
  const status = mark!.parentElement!.querySelector('.av-status')!.getBoundingClientRect()
  expect(box.width).toBeGreaterThan(0)
  expect(box.right).toBeLessThanOrEqual(status.left)
})

it('stays clear of the # badge where a topic of a 1:1 wears the agent face', async () => {
  declared.value = true
  installIdentityDirectoryBridge()
  publishIdentityDirectory({ a: displayIdentity('a', { type: 'agent', display_name: 'agent', avatar: null }) }, null)
  publishChatSummaries([{ id: 'direct', kind: 'dm', name: 'agent', peer_user_id: 'a', first_unread: null, calls: 0 }])
  try {
    await renderWithAppProviders(harness, <div style={{ padding: 16 }}><TopicMark sourceId="direct" /></div>)
    const [mark] = marks()
    const badge = harness.container.querySelector('[data-topic-badge]')!
    expect(mark!.getBoundingClientRect().right).toBeLessThanOrEqual(badge.getBoundingClientRect().left)
  } finally {
    publishChatSummaries([])
  }
})
