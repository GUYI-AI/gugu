/** The Android WebView may not write a picture to the clipboard: the picture is staged and the shell copies it. */
import { expect, it, vi } from 'vitest'
import { copyImage } from '../../../apps/desktop/src/platform/capacitorShare'

const plugin = vi.hoisted(() => ({ stage: vi.fn(async ({ op }: { op: string }) => op === 'begin' ? { id: 'staged' } : undefined), copyImage: vi.fn() }))
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), registerPlugin: () => plugin }))

it('hands the staged picture to the shell to copy', async () => {
  await copyImage(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
  expect(plugin.stage.mock.calls.map(([command]) => command.op)).toEqual(['begin', 'chunk', 'commit'])
  expect(plugin.copyImage).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), name: 'image.png' })
})
