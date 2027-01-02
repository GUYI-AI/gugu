// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

const told = vi.hoisted(() => vi.fn())
const main = vi.hoisted(() => {
  const on = new Map<string, (data: unknown) => void>(), eventSend = vi.fn()
  Object.assign(window, { electronAPI: { eventOn: (channel: string, hear: (data: unknown) => void) => { on.set(channel, hear) }, eventSend } })
  return { on, eventSend }
})
vi.mock('@/lib/files/fileAccess', () => ({ tellFileSaved: told }))
const here = vi.hoisted(() => ({ id: 'me' as string | null }))
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => here.id ? { user: { id: here.id } } : null, observeRendererSession: () => () => {}, getRendererAccessToken: () => null }))
const me = { accountId: 'me', actorId: 'me' }

import { keepFile } from '@/lib/files/keepFile'
import { installInteractionPolicy, type InteractionPolicy } from '@/lib/interactionPolicy'

let uninstall = () => {}
afterEach(() => { uninstall(); told.mockClear(); main.eventSend.mockClear(); here.id = 'me' })
const policy = (more: Partial<InteractionPolicy>): InteractionPolicy => ({ accountId: 'member', preview: 'full', compactAttribution: false,
  exportRoster: '', exportGroup: () => {}, messageActions: () => ({}), ...more })
const files = [{ ref: { message_id: 'message' }, name: 'a.pdf' }]

it('records each file a way out saved, and nothing it cancelled', async () => {
  await keepFile(files, async () => ({ saved: false }))
  expect(told).not.toHaveBeenCalled()
  await keepFile(files, async () => ({ saved: true }))
  expect(told.mock.calls).toEqual([[files[0]!.ref, me]])
})

it('under the restriction lets nothing out, whether or not it is a chat file', async () => {
  uninstall = installInteractionPolicy(policy({ refuseDownload: () => true }))
  const run = vi.fn(async () => ({ saved: true }))
  await expect(keepFile(files, run)).resolves.toEqual({ saved: false })
  await expect(keepFile([], run)).resolves.toEqual({ saved: false })
  expect(run).not.toHaveBeenCalled()
})

it('answers what main asks, with the same rule', async () => {
  const checkDownload = vi.fn(async () => false)
  uninstall = installInteractionPolicy(policy({ checkDownload }))
  main.on.get('files:may-keep')!({ id: 'ask', files })
  await vi.waitFor(() => expect(main.eventSend).toHaveBeenCalledWith('files:may-keep:answer', { id: 'ask', ok: false, by: me }))
  expect(checkDownload).toHaveBeenCalledWith('a.pdf', 'message', null)
})

it('checks the name of a link or an output too, and records no chat file for it', async () => {
  const checkDownload = vi.fn(async () => true)
  uninstall = installInteractionPolicy(policy({ checkDownload }))
  await keepFile([{ name: 'b.zip' }], async () => ({ saved: true }))
  expect(checkDownload).toHaveBeenCalledWith('b.zip', null, null)
  expect(told).not.toHaveBeenCalled()
})

it('records a save for the account that started it, and drops one that ends after it left', async () => {
  for (const next of ['other', null]) {
    here.id = 'me'
    await keepFile(files, async () => { here.id = next; return { saved: true } })
    await keepFile([{ ...files[0]!, actor: me }], async () => ({ saved: true }))
  }
  expect(told).not.toHaveBeenCalled()
})

it('answers main with who is here as its save starts, and drops its record once they left', async () => {
  main.on.get('files:may-keep')!({ id: 'ask', files })
  await vi.waitFor(() => expect(main.eventSend).toHaveBeenCalledWith('files:may-keep:answer', { id: 'ask', ok: true, by: me }))
  main.on.get('files:saved')!({ files, by: me })
  expect(told.mock.calls).toEqual([[files[0]!.ref, me]])
  told.mockClear()
  here.id = 'other'
  main.on.get('files:saved')!({ files, by: me })
  expect(told).not.toHaveBeenCalled()
})
