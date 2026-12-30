import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { installShellSlots, readShellSlots } from '@/lib/shellSlots'
import { WorkspacePanel } from '@/components/WorkspacePanel'

const prepared = vi.hoisted(() => ({ take: vi.fn(), finish: vi.fn() }))
vi.mock('@renderer/app/aux-window-pool', () => ({ takeWindow: prepared.take, finishOpening: prepared.finish }))

afterEach(() => {
  readShellSlots()?.setSlot('workspace-panel', null)
  vi.restoreAllMocks()
})

it('moves the same panel between documents, keeps inputs, and releases the child on return', async () => {
  installShellSlots()
  const surface = document.createElement('div'), frame = document.createElement('iframe')
  document.body.append(surface, frame)
  readShellSlots()!.setSlot('workspace-panel', surface)
  const child = frame.contentWindow!, dispose = vi.fn(), close = vi.fn(), onClose = vi.fn()
  vi.spyOn(child, 'close').mockImplementation(close)
  prepared.take.mockReturnValue({ win: child, root: child.document.body, layer: child.document.body, name: 'test', dispose })
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<WorkspacePanel title="Test" onClose={onClose} onEscape={() => false}>
      {({ detached, toggle, icon }) => <><button type="button" onClick={toggle}>{icon}{detached ? 'Return' : 'Open'}</button><input /></>}
    </WorkspacePanel>))
    const input = surface.querySelector('input')!
    input.value = 'unfinished'
    await act(async () => surface.querySelector('button')!.click())
    expect(child.document.querySelector('input')).toBe(input)
    expect(child.document.querySelector('button')!.textContent).toBe('Return')
    await act(async () => child.document.querySelector('button')!.click())
    expect(surface.querySelector('input')!.value).toBe('unfinished')
    expect(close).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    surface.remove()
    frame.remove()
  }
})
