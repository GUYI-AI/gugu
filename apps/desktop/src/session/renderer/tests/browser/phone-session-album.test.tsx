/**
 * An agent composer's album takes photos only: its picked files go into the draft as they are, so a video would leave with
 * the place it was taken. The chat composer, which converts what the album gives, offers videos too (phone-photo-original).
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { useSessionPhoneTray } from '@/components/chat/useSessionPhoneTray'

it("offers no video in an agent composer's album", async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  function Probe() {
    return <>{useSessionPhoneTray({
      session: 'session', mobile: true, enabled: true, shown: true, editor: { current: null }, fileInput: { current: null },
      addFiles: () => {}, draft: { files: [], remove: () => {} },
    }).photoInputs}</>
  }
  try {
    await act(async () => root.render(<Probe />))
    expect([...host.querySelectorAll('input')].map(input => input.accept)).toEqual(['image/*', 'image/*'])
  } finally { await act(async () => root.unmount()) }
})
