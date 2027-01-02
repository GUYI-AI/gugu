// @vitest-environment jsdom
/** Opening a file from the web page: the browser gets a URL only once the leave still stands, and null is not a failure. */
import { expect, it, vi } from 'vitest'
import type { FileHandle } from '@gugu/core/shared/fileResolver'

vi.mock('@gugu/core/shared/fileResolver', async original => ({ ...await original<object>(), fileBlob: async () => new Blob(['hello']) }))

import { webPlatform } from '@/platform/web'

const file = {} as FileHandle

it('hands the file to the browser, and makes no URL when the leave is refused', async () => {
  const create = vi.fn(() => 'blob:file')
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() })
  // What a browser answers under `noopener`, opened or not.
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  await expect(webPlatform.openRemoteFile(file, 'a.txt', {} as never)).resolves.toBeUndefined()
  expect(open).toHaveBeenCalledWith('blob:file', '_blank', 'noopener,noreferrer')
  create.mockClear()
  open.mockClear()
  const refused = { handingOver: () => { throw new Error('left') } } as never
  await expect(webPlatform.openRemoteFile(file, 'a.txt', refused)).rejects.toThrow('left')
  expect(create).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})
