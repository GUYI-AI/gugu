// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAttachmentFileSelection } from '@/hooks/useAttachmentFileSelection'
import { registerPastedScreenshot } from '@/lib/files/pastedScreenshot'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Every composer takes its files through this one hook: a file over the limit the server names is refused there,
// before anything of it is queued.
const fixture = vi.hoisted(() => ({ limit: undefined as number | undefined, notify: vi.fn(), tooLarge: vi.fn(() => ({ title: 'too large' })) }))
vi.mock('@/lib/files/fileSizeLimit', () => ({ useFileSizeLimit: () => fixture.limit }))
vi.mock('@/lib/files/fileLimitNotice', () => ({ fileTooLargeNotice: fixture.tooLarge }))
vi.mock('@/lib/notices', () => ({ notify: fixture.notify }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/lib/files/compressImage', () => ({ compressImage: () => new Promise(() => undefined) }))
vi.mock('@/session/renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))

const file = (name: string, size: number, type = '') => Object.defineProperty(new File([], name, { type }), 'size', { value: size })
function selection() {
  let value!: ReturnType<typeof useAttachmentFileSelection>
  const Probe = () => { value = useAttachmentFileSelection([], 'chat'); return null }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Probe />))
  return value
}
const names = (picked: { file: File }[]) => picked.map(({ file }) => file.name)

beforeEach(() => { vi.clearAllMocks(); fixture.limit = 100 })

it('takes what fits and says which files do not', () => {
  const fits = file('fits', 100)
  const over = file('over', 101)
  expect(names(selection().choose([fits, over]))).toEqual(['fits'])
  expect(fixture.tooLarge).toHaveBeenCalledWith([over], 100)
  expect(fixture.notify).toHaveBeenCalledOnce()
})

it('leaves a file that goes as a smaller copy to the server', () => {
  const pasted = file('shot.png', 101, 'image/png')
  registerPastedScreenshot(pasted)
  expect(names(selection().choose([pasted]))).toEqual(['shot.png'])
  expect(names(selection().choose([file('album.jpg', 101, 'image/jpeg')], () => true))).toEqual(['album.jpg'])
  expect(fixture.notify).not.toHaveBeenCalled()
})

it('refuses nothing while the limit is unread or there is none', () => {
  fixture.limit = undefined
  expect(names(selection().choose([file('huge', 1e12)]))).toEqual(['huge'])
  expect(fixture.notify).not.toHaveBeenCalled()
})
