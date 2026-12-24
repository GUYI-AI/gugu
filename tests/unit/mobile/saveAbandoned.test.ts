/**
 * Closing a phone's save notice while the bytes are still being handed to the shell writes nothing: what was staged is let
 * go and the native save is never asked.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import { FILE_CHUNK_BYTES } from '@gugu/core/shared/fileResolver'
import { saveToDevice } from '../../../apps/desktop/src/platform/capacitorShare'

const plugin = vi.hoisted(() => ({ stage: vi.fn(), save: vi.fn() }))
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), registerPlugin: () => plugin }))

/** Two frames, so there is a moment between them. */
const video = new Blob([new Uint8Array(FILE_CHUNK_BYTES + 1)], { type: 'video/mp4' })
const ops = () => plugin.stage.mock.calls.map(([command]) => (command as { op: string }).op)
let onStage: (op: string) => void

beforeEach(() => {
  vi.resetAllMocks()
  onStage = () => {}
  plugin.stage.mockImplementation(async ({ op }: { op: string }) => { onStage(op); return op === 'begin' ? { id: 'staged' } : undefined })
  plugin.save.mockResolvedValue({ saved: true })
})

it('stages every frame, then asks the shell to save', async () => {
  await expect(saveToDevice(video, 'talk.mp4', new AbortController().signal)).resolves.toEqual({ saved: true })
  expect(ops()).toEqual(['begin', 'chunk', 'chunk', 'commit'])
  expect(plugin.save).toHaveBeenCalledOnce()
})

it.each([
  ['between frames', 'chunk', ['begin', 'chunk', 'abort']],
  ['as the staging ends', 'commit', ['begin', 'chunk', 'chunk', 'commit', 'abort']],
])('writes nothing when abandoned %s', async (_when, at, sent) => {
  const controller = new AbortController()
  onStage = op => { if (op === at) controller.abort() }
  await expect(saveToDevice(video, 'talk.mp4', controller.signal)).rejects.toThrow('aborted')
  expect(ops()).toEqual(sent)
  expect(plugin.save).not.toHaveBeenCalled()
})
