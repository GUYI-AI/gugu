/** Accounts in their own processes: the window draws the pictures an account's Agent asks for (page-picture-window.ts). */
import { describe, expect, it, vi } from 'vitest'
import { createPagePictureAnswer, pagePicturesInWindow, type CheckScope, type PagePictures } from '../../../../apps/desktop/electron/page-picture-window'

const result = { width: 400, contentHeight: 120, height: 120, consoleMessages: [], picture: { mimeType: 'image/jpeg', data: 'aa' } }
const html = { html: '<p>x</p>', width: 400, appearance: 'light' as const }
const card = { card: { app: 'notes', view: 'card' }, width: 420, appearance: 'light' as const }
const live = () => new AbortController().signal

function setup(window: Partial<PagePictures>) {
  const drawn: PagePictures = { look: vi.fn(async () => ({ label: 'look', mimeType: 'image/jpeg', data: 'bb' }) as never), html: vi.fn(async () => result), card: vi.fn(async () => result), ...window }
  const answer = createPagePictureAnswer(drawn)
  // As over the link: only what JSON carries, for the account the link names.
  const over = (account: string) => pagePicturesInWindow(async (ask) => JSON.parse(JSON.stringify(await answer(JSON.parse(JSON.stringify(ask)), account) ?? null)))
  return { drawn, answer, account: over('a') }
}

describe('pictures of pages for an account process', () => {
  it('draws an html-render page and gugu\'s look in the window', async () => {
    const { drawn, account } = setup({})
    expect(await account.html(html, live())).toEqual(result)
    expect(drawn.html).toHaveBeenCalledWith(html, expect.any(AbortSignal))
    expect(await account.look()).toMatchObject({ label: 'look', data: 'bb' })
  })

  it('has the asking session say which chat files a card may read, one after another', async () => {
    const seen: unknown[] = []
    const { account } = setup({ card: async (_request, agentId, _signal, checkScope) => {
      seen.push(agentId, ...await Promise.allSettled([checkScope('chat-1', 'file-1'), checkScope('chat-2', 'file-2')]))
      return result
    } })
    const checkScope = vi.fn<CheckScope>(async (chatId, itemId) => {
      if (chatId === 'chat-2') throw new Error('not a chat of this session')
      return { chatId: `resolved-${chatId}`, itemId }
    })
    expect(await account.card(card, 'agent-1', live(), checkScope)).toEqual(result)
    expect(checkScope.mock.calls).toEqual([['chat-1', 'file-1'], ['chat-2', 'file-2']])
    expect(seen).toEqual(['agent-1', { status: 'fulfilled', value: { chatId: 'resolved-chat-1', itemId: 'file-1' } },
      { status: 'rejected', reason: expect.objectContaining({ message: 'not a chat of this session' }) }])
  })

  it('says why a picture could not be drawn', async () => {
    const { account } = setup({ html: async () => { throw new Error('the page did not load within 20 s') } })
    await expect(account.html(html, live())).rejects.toThrow('did not load')
  })

  it('stops the drawing when the Agent\'s call goes away', async () => {
    const started = Promise.withResolvers<AbortSignal>()
    const { account } = setup({ html: (_request, signal) => new Promise((_resolve, reject) => {
      started.resolve(signal)
      signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
    }) })
    const call = new AbortController()
    const drawing = account.html(html, call.signal)
    const signal = await started.promise
    call.abort()
    await expect(drawing).rejects.toThrow('stopped')
    expect(signal.aborted).toBe(true)
  })

  it('takes a file\'s answer only from the account whose card it is', async () => {
    let read: Promise<unknown> | undefined
    const { answer } = setup({ card: async (_request, _agent, _signal, checkScope) => { read = checkScope('chat-1', 'file-1'); await read; return result } })
    expect(await answer({ op: 'draw', id: 'd-1', request: card, agentId: 'agent-1' }, 'a')).toEqual({ scope: { chatId: 'chat-1', itemId: 'file-1' } })
    await expect(answer({ op: 'scope', id: 'd-1', scope: { chatId: 'chat-9', itemId: 'file-9' } }, 'b')).rejects.toThrow('not being drawn')
    expect(await answer({ op: 'scope', id: 'd-1', scope: { chatId: 'chat-1', itemId: 'file-1' } }, 'a')).toEqual({ result })
    await expect(read).resolves.toEqual({ chatId: 'chat-1', itemId: 'file-1' })
  })
})
