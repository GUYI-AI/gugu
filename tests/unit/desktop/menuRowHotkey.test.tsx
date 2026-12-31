// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Menu, MenuItem } from '@/components/ui/Menu'

// A row's key, shown at its end, picks that row while its menu is open; a closed menu takes no key.
it('picks the row whose key is pressed in an open menu, and nothing once it is closed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pin = vi.fn()
  const archive = vi.fn()
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const show = (open: boolean) => act(async () => {
    root.render(<Menu open={open} onClose={() => {}} x={1} y={1}>
      <MenuItem hotkey="Control+P" closeOnClick={false} onClick={pin}>Pin</MenuItem>
      <MenuItem hotkey="Control+X" disabled onClick={archive}>Archive</MenuItem>
    </Menu>)
  })
  const press = (key: string) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true }))
  })
  await show(true)
  await press('p')
  expect(pin).toHaveBeenCalledOnce()
  await press('x')
  expect(archive).not.toHaveBeenCalled()
  await show(false)
  await press('p')
  expect(pin).toHaveBeenCalledOnce()
  await act(async () => root.unmount())
})
