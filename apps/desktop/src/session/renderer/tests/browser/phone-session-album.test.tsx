/**
 * An agent composer's album takes photos only: its picked files go into the draft as they are, so a video would leave with
 * the place it was taken. The chat composer, which converts what the album gives, offers videos too (phone-photo-original).
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { useSessionPhoneTray } from '@/components/chat/useSessionPhoneTray'

it("takes only pictures from an agent composer's album", async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const added: string[] = []
  function Probe() {
    return <>{useSessionPhoneTray({
      session: 'session', mobile: true, enabled: true, shown: true, editor: { current: null }, fileInput: { current: null },
      addFiles: files => added.push(...files.map(file => file.name)), draft: { files: [], remove: () => {} },
    }).photoInputs}</>
  }
  try {
    await act(async () => root.render(<Probe />))
    expect([...host.querySelectorAll('input')].map(input => input.accept)).toEqual(['image/*', 'image/*'])
    // A picker may hand back more than it was asked for.
    const album = host.querySelector('input')!, picked = new DataTransfer()
    for (const [name, type] of [['clip.mp4', ''], ['movie.mov', 'video/quicktime'], ['photo.jpg', ''], ['shot.png', 'image/png']] as const) picked.items.add(new File(['x'], name, { type }))
    album.files = picked.files
    await act(async () => { album.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(added).toEqual(['photo.jpg', 'shot.png'])
  } finally { await act(async () => root.unmount()) }
})
