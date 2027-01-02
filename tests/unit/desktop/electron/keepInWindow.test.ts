import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
const main = vi.hoisted(() => ({ window: null as unknown }))
vi.mock('@main/app/window', () => ({ getMainWindow: () => main.window && { webContents: main.window } }))

import { keepInWindow } from '../../../../apps/desktop/electron/session/main/core/keep-in-window'

const files = [{ ref: { item_id: 'item' }, name: 'a.pdf' }]
const by = { accountId: 'me', actorId: 'me' }
/** A window as main sees it: it answers each ask with `ok`, or not at all. */
function window(ok?: boolean) {
  const events = new EventEmitter()
  const send = vi.fn((channel: string, data: { id: string }) => {
    if (channel === 'files:may-keep' && ok !== undefined) events.emit('ipc-message', {}, 'files:may-keep:answer', { id: data.id, ok, by })
  })
  return Object.assign(events, { send, isDestroyed: () => false })
}
const as = <W>(w: W) => { main.window = w; return w }
const said = (w: ReturnType<typeof window>) => w.send.mock.calls.filter(([channel]) => channel === 'files:saved')

describe('keepInWindow: main asks the window before a file goes out and tells it after', () => {
  it('runs and says which file went, and for whom, when the window allows it', async () => {
    const w = as(window(true)), run = vi.fn(async () => ({ saved: true }))
    await expect(keepInWindow(files, run)).resolves.toEqual({ saved: true })
    expect(said(w)).toEqual([['files:saved', { files, by }]])
    expect(w.listenerCount('ipc-message') + w.listenerCount('destroyed')).toBe(0)
  })
  it('does not run when the window refuses, or there is none', async () => {
    const run = vi.fn(async () => ({ saved: true }))
    as(window(false))
    await expect(keepInWindow(files, run)).resolves.toEqual({ saved: false })
    as(null)
    await expect(keepInWindow(files, run)).resolves.toEqual({ saved: false })
    expect(run).not.toHaveBeenCalled()
  })
  it('does not run when the window goes before it answers', async () => {
    const w = as(window()), run = vi.fn(async () => ({ saved: true }))
    const asked = keepInWindow(files, run)
    w.emit('destroyed')
    await expect(asked).resolves.toEqual({ saved: false })
    expect(run).not.toHaveBeenCalled()
  })
  it('says nothing of a cancelled save, or of bytes that are no chat file', async () => {
    const w = as(window(true))
    await keepInWindow(files, async () => ({ saved: false }))
    await keepInWindow([], async () => ({ saved: true }))
    expect(said(w)).toEqual([])
  })
})
