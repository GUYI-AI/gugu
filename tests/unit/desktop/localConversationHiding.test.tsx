// @vitest-environment jsdom
// Hiding a row is this device's view state (panel `hidden`): it survives a remount, and the row's next activity takes the
// hide away for good.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'

type Hiding = { chats: ChatItem[]; hideConversation: (chatId: string) => void }
const row = (id: string, at: string): ChatItem => ({ id, kind: 'group', last_message_at: at } as ChatItem)
const roots: Root[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
beforeEach(() => { localStorage.clear(); vi.resetModules() })
afterEach(() => { act(() => { for (const root of roots.splice(0)) root.unmount() }) })

/** Mounts the hook for `account`; `render(chats)` renders it again, `current()` is its last result. */
async function mount(account: string, chats: ChatItem[]) {
  const { useLocalConversationHiding } = await import('../../../apps/desktop/src/store/useLocalConversationHiding')
  let last: Hiding | null = null
  function Probe({ list }: { list: ChatItem[] }) {
    last = useLocalConversationHiding(account, list) as Hiding
    return null
  }
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  const render = (list: ChatItem[]) => act(() => root.render(<Probe list={list} />))
  render(chats)
  return { render, current: () => last!, unmount: () => act(() => root.unmount()) }
}

it('a hidden row stays hidden across a remount and comes back with newer activity; its entry then goes', async () => {
  const before = [row('g1', '2026-12-03T05:54:00Z'), row('g2', '2026-12-03T05:00:00Z')]
  const first = await mount('acc', before)
  act(() => first.current().hideConversation('g1'))
  expect(first.current().chats.map((chat) => [chat.id, !!chat.hidden])).toEqual([['g1', true], ['g2', false]])
  first.unmount()

  const again = await mount('acc', before)
  expect(again.current().chats.find((chat) => chat.id === 'g1')?.hidden).toBe(true)
  again.render([row('g1', '2026-12-03T05:57:00Z'), before[1]!])
  expect(again.current().chats.find((chat) => chat.id === 'g1')?.hidden).toBeFalsy()
  const { readViewState } = await import('../../../apps/desktop/src/lib/viewStateTable')
  expect(readViewState({ conversation: 'g1', panel: 'hidden', account: 'acc' })).toEqual({})
})

it('another account on the device does not see the hide', async () => {
  const chats = [row('g1', '2026-12-03T05:54:00Z')]
  const mine = await mount('acc', chats)
  act(() => mine.current().hideConversation('g1'))
  const theirs = await mount('other', chats)
  expect(theirs.current().chats[0]!.hidden).toBeFalsy()
})
