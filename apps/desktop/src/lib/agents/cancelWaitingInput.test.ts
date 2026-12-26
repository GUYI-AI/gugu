import { beforeEach, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast }))
const { cancelWaitingInput } = await import('./cancelWaitingInput')

const lost = Object.assign(new Error('link closed'), { name: 'WireError', code: 'DISCONNECTED' })
const giveBack = vi.fn()
const cancel = (id: string, discard: () => Promise<unknown>) => cancelWaitingInput({ id, text: 'words', discard, giveBack })
beforeEach(() => { toast.mockReset(); giveBack.mockReset() })

it('gives the words back once the host let the message go', async () => {
  await cancel('a', async () => { expect(giveBack).not.toHaveBeenCalled() })
  expect(giveBack.mock.calls).toEqual([['words']])
  expect(toast).not.toHaveBeenCalled()
})

it('gives nothing back when the host refuses: the agent has it', async () => {
  await cancel('b', async () => { throw new Error('Session s holds no pending row for b') })
  expect(giveBack).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }))
})

it('gives the words back when the answer is lost, says so, and not a second time when cancelled again', async () => {
  await cancel('c', async () => { throw lost })
  expect(giveBack).toHaveBeenCalledTimes(1)
  expect(toast).toHaveBeenCalledTimes(1)
  await cancel('c', async () => {})
  expect(giveBack).toHaveBeenCalledTimes(1)
})

it('asks the host once for two clicks', async () => {
  let done!: () => void
  const discard = vi.fn(() => new Promise<void>(resolve => { done = resolve }))
  const first = cancel('d', discard)
  await cancel('d', discard)
  done(); await first
  expect(discard).toHaveBeenCalledTimes(1)
  expect(giveBack).toHaveBeenCalledTimes(1)
})
