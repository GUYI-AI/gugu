// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { projectMessagePreview, type MessagePreviewPayload, type MessagePreviewProjection } from '@gugu/session-core/session-record/message-preview'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { createReactHarness } from '../../../support/testHarness'
import { foldedPreviewTurn } from '../../../support/foldedPreviewFixture'
import { activityPreviewSources } from '@gugu/session-chat-ui/activity-preview'

const fixture = vi.hoisted(() => ({ preview: null as MessagePreviewPayload | null, retracted: false, row: {} as { content?: string; content_type?: string } }))
vi.mock('../../../../apps/desktop/src/hooks/useAgentMessagePreview', () => ({ useAgentMessagePreview: () => ({ status: 'live', preview: fixture.preview }) }))
vi.mock('../../../../apps/desktop/src/hooks/useShownAgentName', () => ({ useShownAgentName: (value: { name: string } | Array<{ name: string }>) => Array.isArray(value) ? value.map(row => row.name) : value.name }))
vi.mock('../../../../apps/desktop/src/components/Avatar', () => ({ Avatar: () => <span>Worker</span> }))
vi.mock('../../../../apps/desktop/src/store/chatContext', async original => ({ ...await original<object>(), useChatStore: () => ({ messages: [{ id: '6417511d-8f36-4cbc-8cbb-81ce9f97df72', sender_user_id: '11111111-1111-4111-8111-111111111111', content: 'someone@example.com', retracted_at: fixture.retracted ? '2026-01-01' : null, ...fixture.row }], identitiesById: {} }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/chat/actor-identity', () => ({ chatActor: (id: string) => ({ id, name: id.startsWith('user:111') ? 'Worker' : 'Owner', type: id.startsWith('user:111') ? 'agent' : 'human' }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/chat/chat-name', () => ({ chatDisplayName: () => 'Test group' }))
vi.mock('../../../../apps/desktop/src/lib/chatSummariesBridge', () => ({ subscribeChatNames: () => () => undefined, chatNamesVersion: () => 0, useChatSummaries: () => new Map([['group', { kind: 'group' }]]), readChatSummary: () => ({ kind: 'group' }), resolveChatId: (id: string) => id }))
const { MessagePreviewCard } = await import('../../../../apps/desktop/src/components/MessagePreviewCard')
let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness(); fixture.retracted = false; fixture.row = {} })
afterEach(() => h.cleanup())

const renderPreview = async (projection: MessagePreviewProjection & Partial<Pick<MessagePreviewPayload, 'toolCalls' | 'activeAt'>>, version = true) => {
  fixture.preview = { ...projection, chatId: 'group', agentId: 'agent', rev: 1, epoch: 'fixture', at: 1,
    ...(version ? {} : { activityVersion: undefined }),
  }
  await h.render(<MessagePreviewCard chatId="group" token={{ id: 'agent', name: 'Worker', avatarUrl: null, avatarSeed: 'worker' }} displayName="Worker" open />)
}
const render = (kind: 'received' | 'group' | 'owner', version = true) =>
  renderPreview(projectMessagePreview([foldedPreviewTurn(kind)], activityPreviewSources), version)
it.each(['received', 'group'] as const)('has no folded body in preview text, titles or accessibility attributes for %s activity', async activity => {
  await render(activity)
  expect(h.container.textContent).not.toContain('someone@example.com')
  expect(h.container.innerHTML).not.toContain('someone@example.com')
  expect(h.container.textContent).toMatch(/Worker|Test group/)
})
it('keeps owner dialogue visible when its source is explicitly outside a fold', async () => {
  await render('owner')
  expect(h.container.textContent).toContain('Process someone@example.com')
})
it('does not treat an old unclassified preview payload as proven visible owner dialogue', async () => {
  await render('owner', false)
  expect(h.container.innerHTML).not.toContain('someone@example.com')
})

it('does not show a retracted prompt even when the row with its body is still in the local chat list', async () => {
  fixture.retracted = true
  await renderPreview({
    running: false, now: null, ended: { kind: 'done' }, activityVersion: 1,
    entries: [{
      kind: 'prompt', id: 'prompt', messageId: 'msg:6417511d-8f36-4cbc-8cbb-81ce9f97df72',
      activityVersion: 1, activity: null,
    }],
  })
  expect(h.container.querySelector('[data-preview-prompt="elsewhere"]')).not.toBeNull()
  expect(h.container.innerHTML).not.toContain('someone@example.com')
})

it.each([
  ['card', { v: 1, type: 'task', text: 'Tidy the release notes', deviceId: 'device', machineLabel: 'Mac', agentUserId: 'agent', agentName: 'Worker', sessionId: 'session', projectId: 'project' }],
  ['widget', { v: 2, text: 'Tidy the release notes', app: 'app', view: 'view' }],
])('shows what a %s message says instead of its stored JSON', async (content_type, stored) => {
  fixture.row = { content_type, content: JSON.stringify(stored) }
  await renderPreview({
    running: true, now: null, ended: null, activityVersion: 1,
    entries: [{ kind: 'prompt', id: 'prompt', messageId: 'msg:6417511d-8f36-4cbc-8cbb-81ce9f97df72', activityVersion: 1, activity: null }],
  })
  expect(h.container.querySelector('.mp-prompt-body')?.textContent).toBe('Tidy the release notes')
})

it('coalesces only adjacent tool blocks and keeps the presentation of truncated text between them', async () => {
  await renderPreview({
    running: true, now: 'reading', ended: null, activityVersion: 1,
    entries: [
      { kind: 'tool', id: 'read-a', state: 'reading', count: 1 },
      { kind: 'tool', id: 'edit', state: 'editing', count: 1 },
      { kind: 'tool', id: 'read-b', state: 'reading', count: 2 },
      { kind: 'text', id: 'tail', text: 'visible tail', truncated: true, at: null, activity: null, activityVersion: 1 },
      { kind: 'tool', id: 'read-c', state: 'reading', count: 4 },
    ],
  })
  const blocks = Array.from(h.container.querySelectorAll<HTMLElement>('[data-preview-entry]'))
  expect(blocks.map((block) => block.dataset.previewEntry)).toEqual(['tool', 'text', 'tool'])
  expect(blocks[0]?.textContent).toContain('3')
  expect(blocks[1]?.textContent).toBe('…visible tail')
  expect(blocks[2]?.textContent).toContain('4')
  expect(h.container.querySelector('[data-preview-now="reading"]')).not.toBeNull()
})

it('shows a reply written in Markdown as its words', async () => {
  await renderPreview({
    running: true, now: null, ended: null, activityVersion: 1,
    entries: [{ kind: 'text', id: 'reply', truncated: true, at: null, activity: null, activityVersion: 1,
      text: '727 |\n| East | 9 |\n\n## By store\n**West** fell most.\n| Store | Q3 |\n|---|--:|\n| West | 22.3% |' }],
  })
  expect(h.container.querySelector('.mp-text')?.textContent).toBe('…727 East 9 By store West fell most. Store Q3 West 22.3%')
})

it('shows the lines of a reply that is only code', async () => {
  await renderPreview({
    running: true, now: null, ended: null, activityVersion: 1,
    entries: [{ kind: 'text', id: 'code', truncated: false, at: null, activity: null, activityVersion: 1,
      text: '```sql\nselect 1\n```' }],
  })
  expect(h.container.querySelector('.mp-text')?.textContent).toBe('select 1')
})

it('says a reply that is only a picture is one, without its address', async () => {
  await renderPreview({
    running: true, now: null, ended: null, activityVersion: 1,
    entries: [{ kind: 'text', id: 'picture', truncated: false, at: null, activity: null, activityVersion: 1, text: '![](https://example.test/a.png)' }],
  })
  expect(h.container.querySelector('.mp-text')?.textContent).not.toContain('example.test')
  expect(h.container.querySelector('.mp-text')?.textContent).toMatch(/\[图片\]|\[Image\]|quoteLine\.image/)
})

const filed = '[附件] list.docx (application/octet-stream)\n[URL] https://example.com/list.docx\n[Size] 3516\n[Kind] file'
it.each([
  ['a voice message', '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=2100\n[转写] see you at three', 'see you at three'],
  ['files sent with words', `${filed}\n[Caption]\nrelease checklist`, 'release checklist'],
  ['a file sent without words', filed, '[文件] list.docx'],
])('shows what %s says instead of how its row is stored', async (_, content, words) => {
  fixture.row = { content_type: 'attachment', content }
  await renderPreview({
    running: true, now: null, ended: null, activityVersion: 1,
    entries: [{ kind: 'prompt', id: 'prompt', messageId: 'msg:6417511d-8f36-4cbc-8cbb-81ce9f97df72', activityVersion: 1, activity: null }],
  })
  expect(h.container.querySelector('.mp-prompt-body')?.textContent).toBe(words)
})

it('says on its top line what the live preview says: the calls and how long ago the agent last did something', async () => {
  const running = { running: true, now: null, ended: null, activityVersion: 1 as const, entries: [] }
  await renderPreview({ ...running, toolCalls: 3, activeAt: Date.now() - 19 * 60_000 })
  expect(h.container.querySelector('.mp-meta')?.textContent).toMatch(/3.*19/)
  // Nothing done that the host knows of: no time is made up.
  await renderPreview({ ...running, toolCalls: 0, activeAt: null })
  expect(h.container.querySelector('.mp-meta')?.textContent).toBe(i18n.t('runtime.stateWord.running', { ns: 'agents' }))
  // An older host sends neither.
  await renderPreview(running)
  expect(h.container.querySelector('.mp-meta')?.textContent).toBe(i18n.t('runtime.stateWord.running', { ns: 'agents' }))
})
