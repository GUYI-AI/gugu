/**
 * @@@menu-target: a right-clicked link's menu, as the menu draws it — the link's rows only, never the message's or the
 * words', and only what a click cannot do (its click opens it). A web link: the system browser, copy. A file named by its
 * path: the default app and Finder (when it is on this computer), copy the path. MsgMoreMenu hands its actions on whole.
 */
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { MsgMoreMenu } from '@/components/chat/MsgMoreMenu'
import type { MessageActionTarget } from '@/components/chat/messageActionItems'
import { AuthContext } from '@/store/auth'
import { applyLocalePreference } from '@/i18n/runtime'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

let unmount: (() => void) | null = null
afterEach(() => { unmount?.(); unmount = null })

const noop = () => {}
async function rows(link: Pick<MessageActionTarget, 'linkKind' | 'onOpenLinkSystem' | 'onOpenLinkWithApp' | 'onRevealLink' | 'onCopyLink'>) {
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

it('a file on this computer: default app, Finder, copy path — nothing else', async () => {
  const drawn = await rows({ linkKind: 'path', onOpenLinkWithApp: noop, onRevealLink: noop, onCopyLink: noop })
  expect(Object.keys(drawn)).toEqual(['openLinkWithApp', 'revealLink', 'copyLink'])
  expect(drawn).toMatchObject({ openLinkWithApp: 'Open with default app', copyLink: 'Copy path' })
  expect(drawn.revealLink).toMatch(/^Show in (Finder|File Explorer|File Manager)$/)
})

it('a web link: the system browser and copy — nothing else', async () => {
  const drawn = await rows({ linkKind: 'web', onOpenLinkSystem: noop, onCopyLink: noop })
  expect(drawn).toEqual({ openLinkSystem: 'Open in system browser', copyLink: 'Copy link' })
})
