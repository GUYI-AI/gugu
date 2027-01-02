// @vitest-environment jsdom
/** A message's avatar, Ctrl-clicked, opens the sender's private chat when the held row says so, and drawing it reads nobody. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/openMessageSender', () => ({ openMessageSender: opened }))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))

import { MemberProfileAvatarButton } from '../../../../apps/desktop/src/components/MemberProfileAvatarButton'
import { MessageSenderContext } from '../../../../apps/desktop/src/components/chat/MessageSenderContext'
import { Popover } from '../../../../apps/desktop/src/components/ui/Popover'
import { installIdentityDirectoryBridge, publishIdentityDirectory, publishProfileDirectory, readIdentityDirectoryBridge } from '../../../../apps/desktop/src/lib/account/identityDirectoryBridge'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
let asked: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  installIdentityDirectoryBridge()
  asked = vi.spyOn(readIdentityDirectoryBridge()!, 'ensure')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); container.remove(); publishProfileDirectory(null); publishIdentityDirectory(null, null); opened.mockReset(); asked.mockRestore() })

const draw = (openable: boolean | undefined) => {
  // The sender is a known identity; `openable` undefined is a row cached before this client knew the column.
  publishIdentityDirectory({ bot: { id: 'bot', type: 'agent' } as never }, null)
  publishProfileDirectory({ bot: { id: 'bot', openable } as never })
  const handle = Popover.createHandle()
  act(() => root.render(
    <MessageSenderContext.Provider value={{ kind: 'sender', userId: 'bot' } as never}>
      <Popover.Root handle={handle}>
        <MemberProfileAvatarButton member={{ id: 'bot', type: 'agent', displayName: 'Bot' } as never} testId={'avatar' as never}
          profile={{ handle: handle as never, payload: {} as never }} />
      </Popover.Root>
    </MessageSenderContext.Provider>))
}
const ctrlClick = () => act(() => { container.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })) })

describe('a message avatar Ctrl-clicked', () => {
  it('opens the private chat beside when the held row says this account may', () => {
    draw(true)
    ctrlClick()
    expect(opened).toHaveBeenCalledWith({ kind: 'sender', userId: 'bot' }, true)
  })

  it.each([false, undefined])('opens the card instead when the held row says %s, and asks for no row, drawn or clicked', (openable) => {
    draw(openable)
    ctrlClick()
    expect(opened).not.toHaveBeenCalled()
    expect(asked).not.toHaveBeenCalled()
  })
})
