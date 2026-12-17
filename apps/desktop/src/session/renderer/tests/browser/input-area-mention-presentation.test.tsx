import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, MessageProvider } from '@gugu/session-ui/react/components'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { createLocalSessionMentionProvider } from '@renderer/lib/chat/local-session-mention-provider'
import { useSessionAgentCreationTools } from '@renderer/lib/chat/use-session-agent-creation-tools'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import type { GroupRosterCandidate } from '@/lib/mention'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import { faceImageUrl, identityFace } from '@/lib/identityFace'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@renderer/lib/shell-port', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/shell-port')>(),
  shellPort: () => ({ sessionPeers: async () => [{ sessionId: 'task-claude', title: 'Claude', engine: 'codex',
    identity: { users: { id: 'agent-claude', display_name: 'Claude', gugu_number: 123 } },
  }] }),
}))

const customAvatar = faceImageUrl(identityFace({ id: 'alice-uploaded-avatar', avatar: null, type: 'human' }), 'test')!
const members: GroupRosterCandidate[] = [
  { id: 'human-alice', name: 'Alice', type: 'human', avatar: customAvatar },
  { id: 'agent-claude', name: 'Claude', type: 'agent' },
]

let root: Root | null = null
let host: HTMLDivElement | null = null
const sessionMentions = createLocalSessionMentionProvider()

function SessionEditor() {
  const { renderMentionIcon } = useSessionAgentCreationTools()
  return <MessageProvider locale="en-US" translate={translateSessionMessage}>
    <ChatComposer editorOptions={{ inputTestId: 'session-mention-editor' }} mentionProvider={sessionMentions}
      renderMentionIcon={renderMentionIcon} onSubmit={() => {}} onInputChange={() => {}} />
  </MessageProvider>
}

describe('participant mention presentation', () => {
  beforeEach(async () => {
    await page.viewport(900, 720)
    setLocalePreference('en-US')
    installIdentityDirectoryBridge()
    publishIdentityDirectory(Object.fromEntries(members.map((member) => [member.id,
      displayIdentity(member.id, { type: member.type, display_name: member.name, avatar: member.avatar ?? null }),
    ])), null)
    host = document.createElement('div')
    host.style.cssText = 'position:absolute;left:40px;top:340px;width:min(640px, calc(100vw - 80px))'
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <LocalizationProvider>
        <ChatMessageComposer onSend={vi.fn(async () => {})} chatId="group-1" isGroupChat groupMembers={members} />
      </LocalizationProvider>,
    )
  })

  afterEach(() => {
    root?.unmount()
    host?.remove()
    root = null
    host = null
    publishIdentityDirectory(null, null)
  })

  it.each([390, 900].flatMap((width) => [
    { name: 'Alice', id: 'human-alice' },
    { name: 'Claude', id: 'agent-claude' },
    { name: 'Everyone', id: '*' },
  ].map((member) => ({ ...member, width }))))('shows an avatar in suggestions and an avatar-free @$name pill at $width px', async ({ name, id, width }) => {
    await page.viewport(width, 720)
    // The composer was mounted at 900px; the window resize event switches it to the new width later.
    await until(`the composer follows the ${width}px window`, () => document.querySelector('[data-slot="composer"]')?.hasAttribute('data-mobile') === width < 720)
    const input = page.getByTestId('chat-composer')
    await input.click()
    await userEvent.keyboard('@')
    const option = page.getByRole('option', { name: new RegExp(name) })
    await until('participant option is available', () => option.elements().length === 1)
    expect(option.element().querySelector('img, svg[role="img"]'), 'use the participant avatar, not a first initial').not.toBeNull()
    if (id === 'human-alice') expect(option.element().querySelector('img')?.getAttribute('src')).toBe(customAvatar)
    if (id === '*') expect(option.element().textContent?.replace('↵', '')).toBe('Everyone')

    await option.click()
    await until('participant pill is inserted', () => input.element().querySelector(`[data-mention-id="${id}"]`) !== null)
    const pill = input.element().querySelector(`[data-mention-id="${id}"]`)!
    expect(pill.textContent).toBe(`@${name}`)
    expect(pill.querySelector('img, svg[role="img"]'), 'selected mentions only show @name').toBeNull()
    expect(page.getByRole('button', { name: `Remove @${name}` }).elements(), 'a participant pill is one token, no hover ✕').toHaveLength(0)
    // Picking adds a trailing space; the next Backspace takes the whole pill, ❌ leaves a bare「@」.
    await userEvent.keyboard('{Backspace}{Backspace}')
    await until('participant pill is removed whole', () => input.element().querySelector(`[data-mention-id="${id}"]`) === null)
    expect(input.element().textContent).not.toContain('@')
  })

  it.each([390, 900])('a click on a mention puts the caret right after it at $0 px', async (width) => {
    await page.viewport(width, 720)
    // The composer was mounted at 900px; the window resize event switches it to the new width later.
    await until(`the composer follows the ${width}px window`, () => document.querySelector('[data-slot="composer"]')?.hasAttribute('data-mobile') === width < 720)
    const input = page.getByTestId('chat-composer')
    await input.click()
    await userEvent.keyboard('@Alice')
    const option = page.getByRole('option', { name: /Alice/ })
    await until('participant option is available', () => option.elements().length === 1)
    await option.click()
    await until('participant pill is inserted', () => input.element().querySelector('[data-mention-id="human-alice"]') !== null)
    await userEvent.keyboard('tail')
    const pill = input.element().querySelector<HTMLElement>('[data-mention-id="human-alice"]')!
    for (const x of [3, pill.getBoundingClientRect().width - 3]) {
      const focused = document.activeElement as HTMLElement
      focused.blur()
      await userEvent.click(pill, { position: { x, y: 8 } })
      expect(document.activeElement).toBe(input.element())
      await userEvent.keyboard('!')
      expect(input.element().textContent?.replace(/\u00a0/g, ' ')).toBe('@Alice! tail')
      await userEvent.keyboard('{Backspace}')
      expect(input.element().querySelector('[data-mention-id="human-alice"]'), 'typing never replaces the mention').not.toBeNull()
    }
  })

  it('shows the task identity avatar in suggestions and only @name in its pill', async () => {
    root!.render(<LocalizationProvider><SessionEditor /></LocalizationProvider>)
    const input = page.getByTestId('session-mention-editor')
    await input.click()
    await userEvent.keyboard('@Claude')
    const option = page.getByRole('option', { name: /Claude/ })
    await until('task peer is available', () => option.elements().length === 1)
    // The mention row draws the same face string an <img>-only surface gets.
    expect(option.element().querySelector('img[data-face="agent"]')?.getAttribute('src')).toBe(faceImageUrl(identityFace({ id: 'agent-claude', avatar: null, type: 'agent' }), 'test'))
    await option.click()
    await until('task peer pill is inserted', () => input.element().querySelector('[data-mention-id="aid:agent-claude"]') !== null)
    const pill = input.element().querySelector('[data-mention-id="aid:agent-claude"]')!
    expect(pill.textContent).toBe('@Claude')
    expect(pill.querySelector('img, svg[role="img"]')).toBeNull()
  })

  it('shows only @name when a member is inserted from their profile', async () => {
    root!.render(<LocalizationProvider><ChatMessageComposer onSend={vi.fn(async () => {})} isGroupChat groupMembers={members}
      mentionToInsert={{ id: 'agent-claude', name: 'Claude' }} onMentionInserted={vi.fn()} /></LocalizationProvider>)
    const input = page.getByTestId('chat-composer')
    await until('profile mention is inserted', () => document.querySelector('[data-testid="chat-composer"] [data-mention-id="agent-claude"]') !== null)
    const pill = input.element().querySelector('[data-mention-id="agent-claude"]')!
    expect(pill.textContent).toBe('@Claude')
    expect(pill.querySelector('img, svg[role="img"]')).toBeNull()
  })

  it('keeps a participant label visible when a stale result carries file kind', async () => {
    const provider = {
      isQueryActive: () => true,
      search: async () => [{ id: 'agent-code-x1', label: 'codeX1', name: 'codeX1', kind: 'file' as const, role: 'agent' as const }],
    }
    root!.render(<MessageProvider locale="en-US" translate={translateSessionMessage}>
      <ChatComposer editorOptions={{ inputTestId: 'stale-mention-editor' }} mentionProvider={provider} onSubmit={() => {}} />
    </MessageProvider>)
    const input = page.getByTestId('stale-mention-editor')
    await input.click()
    await userEvent.keyboard('@')
    const option = page.getByRole('option', { name: /codeX1/ })
    await until('stale participant option is available', () => option.elements().length === 1)
    await option.click()
    const pill = input.element().querySelector('[data-mention-id="agent-code-x1"]')!
    expect(pill.textContent).toBe('@codeX1')
    expect(pill.querySelector('button'), 'participant mentions must not expose a file remove button').toBeNull()
  })

  it('draws a file pill with its family glyph and keeps its place apart from the name', async () => {
    const provider = {
      isQueryActive: () => true,
      search: async () => [{ id: '/w/notes/report.pdf', label: 'report.pdf (Lines 3–4)', name: 'report.pdf (Lines 3–4)', kind: 'file' as const }],
    }
    root!.render(<MessageProvider locale="en-US" translate={translateSessionMessage}>
      <ChatComposer editorOptions={{ inputTestId: 'file-mention-editor' }} mentionProvider={provider} onSubmit={() => {}} />
    </MessageProvider>)
    const input = page.getByTestId('file-mention-editor')
    await input.click()
    await userEvent.keyboard('@')
    const option = page.getByRole('option', { name: /report\.pdf/ })
    await until('file option is available', () => option.elements().length === 1)
    await option.click()
    await until('file pill is inserted', () => input.element().querySelector('[data-mention-id="/w/notes/report.pdf"]') !== null)
    const pill = input.element().querySelector('[data-mention-id="/w/notes/report.pdf"]')!
    expect(pill.querySelector('svg')?.getAttribute('data-file-icon')).toBe('pdf')
    expect([...pill.querySelectorAll('span')].map(span => span.textContent)).toContain(' (Lines 3–4)')
  })
})
