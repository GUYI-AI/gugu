/**
 * @@@menu-target: a right-clicked link's menu, as the menu draws it — the link's rows only, never the message's or the
 * words', and only what a click cannot do (its click opens it). A web link: the system browser, copy. A file named by its
 * path: the system rows every file has (when it is on this computer). MsgMoreMenu hands its actions on whole.
 */
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { MsgMoreMenu } from '@/components/chat/MsgMoreMenu'
import type { MessageActionTarget } from '@/components/chat/messageActionItems'
import { AuthContext } from '@/store/auth'
import { applyLocalePreference } from '@/i18n/runtime'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

let unmount: (() => void) | null = null
afterEach(() => { unmount?.(); unmount = null; vi.unstubAllGlobals() })

const noop = () => {}
async function draw(link: Pick<MessageActionTarget, 'linkKind' | 'fileSource' | 'onOpenLinkSystem' | 'onCopyLink'>) {
  applyLocalePreference('en-US', false)
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  root.render(<AuthContext.Provider value={{ user: { id: 'fixture-user', email: 'fixture@example.invalid', nickname: 'Fixture' }, loading: false, status: 'authenticated',
    updateUser() {}, async logout() { return { success: true } } }}>
    <MsgMoreMenu x={30} y={30} content="See the clip" hasHoverBar isRetracted={false} onClose={noop} onReact={noop} about="link" onCopy={noop} onReply={noop} onForward={noop} onQuoteToComposer={noop} {...link} />
  </AuthContext.Provider>)
  unmount = () => { root.unmount(); host.remove() }
}

async function rows(link: Parameters<typeof draw>[0]) {
  await draw(link)
  await until('menu drawn', () => !!document.querySelector('[data-testid="message-action-copyLink"]'))
  return Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-testid^="message-action-"]:not([data-testid="message-action-menu"])')]
    .map(row => [row.dataset.testid!.slice('message-action-'.length), row.textContent?.trim() ?? '']))
}

it('a file on this computer: the rows every file has, as a chat file\'s menu draws them', async () => {
  vi.stubGlobal('electronAPI', {})
  await draw({ linkKind: 'path', fileSource: { kind: 'local', path: '/home/me/notes.md', open: true, reveal: noop }, onCopyLink: noop })
  await until('file rows drawn', () => !!document.querySelector('[data-testid="file-reveal"]'))
  expect([...document.querySelectorAll<HTMLElement>('[data-testid^="file-"]')].map(row => row.dataset.testid)).toEqual(['file-open-with', 'file-reveal', 'file-copy'])
  expect(document.querySelector('[data-testid="message-action-copyLink"]')).toBeNull()
  expect(document.querySelector('[data-testid="file-copy"]')?.textContent).toContain('Copy Local Path')
})

it('a web link: the system browser and copy — nothing else', async () => {
  const drawn = await rows({ linkKind: 'web', onOpenLinkSystem: noop, onCopyLink: noop })
  expect(drawn).toEqual({ openLinkSystem: 'Open in system browser', copyLink: 'Copy link' })
})
