/**
 * @@@menu-target: a right-clicked link's menu, as the menu draws it — the link's rows only, never the message's or the
 * words', and only what a click cannot do (its click opens it). A web link: the system browser, copy. A file named by its
 * path: 打开方式 › (when it is on this computer: its programs, then Finder), copy the path. MsgMoreMenu hands its actions
 * on whole.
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

// A computer's programs for the file: the system's answer (main's `app.fileOpeners`), the file manager last.
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'electron' } }
})
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<typeof import('@renderer/lib/ipc')>(),
  rpc: { app: { fileOpeners: async () => [{ id: '/Applications/QuickTime Player.app', label: 'QuickTime Player' }, { id: 'finder', label: 'Show in Finder' }] } },
}))

let unmount: (() => void) | null = null
afterEach(() => { unmount?.(); unmount = null })

const noop = () => {}
async function rows(link: Pick<MessageActionTarget, 'linkKind' | 'onOpenLinkSystem' | 'openWith' | 'onCopyLink'>) {
  applyLocalePreference('en-US', false)
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  root.render(<AuthContext.Provider value={{ user: { id: 'fixture-user', email: 'fixture@example.invalid', nickname: 'Fixture' }, loading: false, status: 'authenticated',
    updateUser() {}, async logout() { return { success: true } } }}>
    <MsgMoreMenu x={30} y={30} content="See the clip" hasHoverBar isRetracted={false} onClose={noop} onReact={noop} about="link" onCopy={noop} onReply={noop} onForward={noop} onQuoteToComposer={noop} {...link} />
  </AuthContext.Provider>)
  unmount = () => { root.unmount(); host.remove() }
  await until('menu drawn', () => !!document.querySelector('[data-testid="message-action-copyLink"]'))
  return Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-testid^="message-action-"]:not([data-testid="message-action-menu"])')]
    .map(row => [row.dataset.testid!.slice('message-action-'.length), row.textContent?.trim() ?? '']))
}

it('a file on this computer: 打开方式 ›, copy path — nothing else', async () => {
  await rows({ linkKind: 'path', openWith: { path: '/Users/me/clip.mp4' }, onCopyLink: noop })
  await until('openers answered', () => !!document.querySelector('[data-testid="message-action-openWith"]'))
  const shown = Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-testid^="message-action-"]:not([data-testid="message-action-menu"])')]
    .map(row => [row.dataset.testid!.slice('message-action-'.length), row.textContent?.trim() ?? '']))
  expect(shown).toEqual({ openWith: 'Open with', copyLink: 'Copy path' })
})

it('a web link: the system browser and copy — nothing else', async () => {
  const drawn = await rows({ linkKind: 'web', onOpenLinkSystem: noop, onCopyLink: noop })
  expect(drawn).toEqual({ openLinkSystem: 'Open in system browser', copyLink: 'Copy link' })
})
