/**
 * @@@link-menu: the rows a right-clicked link adds to a message's menu, as the menu draws them. A web link keeps its own
 * three; a file named by its path is opened, given to the default app and Finder (when it is on this computer) and its
 * path copied. Every row reaches the drawn menu: MsgMoreMenu hands its caller's actions on whole.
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
async function rows(link: Pick<MessageActionTarget, 'linkKind' | 'onOpenLink' | 'onOpenLinkSystem' | 'onOpenLinkWithApp' | 'onRevealLink' | 'onCopyLink'>) {
  applyLocalePreference('en-US', false)
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  root.render(<AuthContext.Provider value={{ user: { id: 'fixture-user', email: 'fixture@example.invalid', nickname: 'Fixture' }, loading: false, status: 'authenticated',
    updateUser() {}, async logout() { return { success: true } } }}>
    <MsgMoreMenu x={30} y={30} content="See the clip" hasHoverBar isRetracted={false} onClose={noop} onReact={noop} onCopy={noop} {...link} />
  </AuthContext.Provider>)
  unmount = () => { root.unmount(); host.remove() }
  await until('menu drawn', () => !!document.querySelector('[data-testid="message-action-copyLink"]'))
  return Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-testid^="message-action-"]')]
    .map(row => [row.dataset.testid!.slice('message-action-'.length), row.textContent?.trim() ?? '']))
}

it('a file on this computer: open, default app, Finder, copy path', async () => {
  const drawn = await rows({ linkKind: 'path', onOpenLink: noop, onOpenLinkWithApp: noop, onRevealLink: noop, onCopyLink: noop })
  expect(drawn).toMatchObject({ openLink: 'Open', openLinkWithApp: 'Open with default app', copyLink: 'Copy path' })
  expect(drawn.revealLink).toMatch(/^Show in (Finder|File Explorer|File Manager)$/)
  expect(drawn.openLinkSystem).toBeUndefined()
})

it('a web link keeps its three rows', async () => {
  const drawn = await rows({ linkKind: 'web', onOpenLink: noop, onOpenLinkSystem: noop, onCopyLink: noop })
  expect(drawn).toMatchObject({ openLink: 'Open in Gugu browser', openLinkSystem: 'Open in system browser', copyLink: 'Copy link' })
  expect(drawn.revealLink).toBeUndefined()
})
