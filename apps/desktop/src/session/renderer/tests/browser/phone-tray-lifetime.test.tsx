import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useSessionPhoneTray } from '@/components/chat/useSessionPhoneTray'

type Recent = { selected: ReadonlySet<string>; onRemove: (photo: { id: string }) => void }
type PickPhoto = (files: File[], id: string) => void
const tray = vi.hoisted(() => ({} as { pick: PickPhoto; recent: Recent }))
vi.mock('@/components/chat/ComposerExpressionPicker', () => ({ default: () => null }))
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ useSessionInputAccount: () => 'owner' }))
vi.mock('@/components/chat/usePhoneComposerTray', () => ({
  usePhoneComposerTray: ({ onPhotos }: { onPhotos: PickPhoto }) => {
    tray.pick = onPhotos
    return { expressionsShown: false, panel: ({ recent }: { recent: Recent }) => { tray.recent = recent; return null } }
  },
}))

it('visits only current draft files, including after removal and a scope change', async () => {
  const root = createRoot(document.createElement('div'))
  const live = new Set<File>()
  const visited = new Set<File>()
  function Probe({ session }: { session: string }) {
    const files: File[] = []
    for (const file of live) {
      Object.defineProperty(files, files.length, { get() { visited.add(file); return file } })
    }
    const draft = {
      files,
      // Only used by the previous host API; both versions run exactly the same probe.
      holds(file: File) { visited.add(file); return live.has(file) },
      remove(file: File) { live.delete(file) },
    }
    useSessionPhoneTray({
      session, mobile: true, enabled: true, shown: true, editor: { current: null }, fileInput: { current: null },
      addFiles: files => files.forEach(file => live.add(file)), draft,
    })
    return null
  }
  async function draw(session: string) {
    visited.clear()
    await act(async () => root.render(<Probe session={session} />))
    return { count: visited.size, bytes: [...visited].reduce((n, file) => n + file.size, 0) }
  }
  try {
    await draw('A')
    for (let n = 0; n < 12; n++) {
      const id = String(n)
      const file = new File([new Uint8Array(32 * 1024)], id + '.jpg')
      await act(async () => tray.pick([file], id))
      await draw('A')
      expect(visited.has(file)).toBe(true)
      expect(tray.recent.selected.has(id)).toBe(true)
      tray.recent.onRemove({ id })
      await draw('A')
      expect(live.size).toBe(0)
      expect(tray.recent.selected.size).toBe(0)
    }
    expect.soft(await draw('A')).toEqual({ count: 0, bytes: 0 })
    expect.soft(await draw('B')).toEqual({ count: 0, bytes: 0 })
  } finally { await act(async () => root.unmount()) }
})
