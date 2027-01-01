import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useState } from 'react'
import { page, userEvent } from 'vitest/browser'
import { PopoverContent, PopoverRoot, PopoverTrigger } from '@/components/ui/Popover'
import { Sheet, PAGE_MODAL_FRAME } from '@/components/ui/Sheet'
import { NavigationHistoryStore } from '@renderer/lib/stores/navigation-history-store'
import { NavigationStore } from '@renderer/lib/stores/navigation-store'
import { UI_EVENTS } from '@/lib/uiEvents'
import '@/styles/tokens.css'
import '@renderer/index.css'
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
    const nav = new NavigationStore(new NavigationHistoryStore())
    nav.navigate('new-session')
    expect(onClose).not.toHaveBeenCalled()
    expect(child.document.querySelector('input')).toBe(input)
    expect(child.document.querySelector('button')!.textContent).toBe('Return')
    await act(async () => child.document.querySelector('button')!.click())
    expect(surface.querySelector('input')!.value).toBe('unfinished')
    expect(close).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledOnce()
    nav.registerView('apps', { modal: true })
    nav.navigate('apps')
    nav.updateViewParams('new-session', {})
    expect(onClose).toHaveBeenCalledOnce()
    nav.navigate('automations')
    nav.navigate('new-session')
    nav.navigateTransient('session', { projectId: 'project', sessionId: 'child' })
    nav.navigateTransient('chat', { chatId: 'main' })
    expect(onClose).toHaveBeenCalledTimes(3)
    nav.navigate('chat', { chatId: 'topic' })
    expect(onClose).toHaveBeenCalledTimes(4)
  } finally {
    await act(async () => root.unmount())
    surface.remove()
    frame.remove()
  }
})

it.each([false, true])('opens in front of a dialog without losing its draft (panel already open: %s)', async alreadyOpen => {
  installShellSlots()
  const surface = document.createElement('div')
  document.body.append(surface)
  readShellSlots()!.setSlot('workspace-panel', surface)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const clicked = vi.fn()
  function Host() {
    const [open, setOpen] = useState(alreadyOpen)
    const [dialog, setDialog] = useState(!alreadyOpen)
    return <>
      <button onClick={() => setDialog(true)} type="button">Show dialog</button>
      {dialog && <Sheet {...PAGE_MODAL_FRAME} ariaLabel="Source" onClose={() => setDialog(false)}>
        <input aria-label="Draft" />
        <button type="button" onClick={() => {
          window.dispatchEvent(new CustomEvent(UI_EVENTS.openOrganization))
          setOpen(true)
        }}>Open panel</button>
      </Sheet>}
      {open && <WorkspacePanel title="Page" onClose={() => setOpen(false)} onEscape={() => false}>
        {() => <button type="button" onClick={clicked}>Read page</button>}
      </WorkspacePanel>}
    </>
  }
  try {
    await act(async () => root.render(<Host />))
    if (alreadyOpen) await act(async () => host.querySelector('button')!.click())
    const draft = page.getByRole('textbox', { name: 'Draft' })
    await userEvent.fill(draft, 'in progress')
    await userEvent.click(page.getByRole('button', { name: 'Open panel' }))
    await userEvent.click(page.getByRole('button', { name: 'Read page' }))
    expect(clicked).toHaveBeenCalledOnce()
    await userEvent.keyboard('{Escape}')
    await expect.element(draft).toHaveValue('in progress')
    expect(surface.querySelector('section')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    surface.remove()
  }
})

it('opens a clickable filter above a workspace panel in its normal slot', async () => {
  installShellSlots()
  const surface = document.createElement('div')
  surface.style.cssText = 'position:fixed;inset:0'
  const host = document.createElement('div')
  document.body.append(surface, host)
  readShellSlots()!.setSlot('workspace-panel', surface)
  const root = createRoot(host)
  const select = vi.fn()
  try {
    await act(async () => root.render(<WorkspacePanel title="Report" onClose={() => {}} onEscape={() => false}>
      {() => <div style={{ width: '100%', padding: 36 }}>
        <PopoverRoot>
          <PopoverTrigger>Choose dates</PopoverTrigger>
          <PopoverContent><button type="button" onClick={select}>Last week</button></PopoverContent>
        </PopoverRoot>
      </div>}
    </WorkspacePanel>))
    await userEvent.click(page.getByRole('button', { name: 'Choose dates' }))
    await userEvent.click(page.getByRole('button', { name: 'Last week' }))
    expect(select).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    surface.remove()
  }
})
