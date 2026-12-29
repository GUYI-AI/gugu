/**
 * CDP bypasses the native hit test. Check the computed drag regions with real CSS, including the
 * separate Windows/Linux title bar. Native outside presses need an Electron run with OS input.
 */
import { createElement, Fragment, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Dialog as KitDialog, OpenLayer } from '@gugu/session-ui/react/primitives';
import { WINDOW_TITLEBAR_HEIGHT_PX } from '@/lib/window-chrome';
import { SurfaceShown } from '@/lib/retainedSurface';
import { page, userEvent } from 'vitest/browser';
import { SettingsSelect } from '@/components/settings/SettingsSelect';
import { Sheet } from '@/components/ui/Sheet';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import '@/styles/tokens.css';
import '@/components/WindowTitleBar.css';
import '@renderer/index.css';

const { Popover } = await import('@/components/ui/Popover');
const { Menu, MenuItem } = await import('@/components/ui/Menu');
const SessionPopover = await import('@renderer/lib/ui/popover');
const SessionDrawer = await import('@renderer/lib/ui/drawer');

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => { harness = createReactHarness(); });
afterEach(() => {
  harness.cleanup();
  document.documentElement.style.removeProperty('--window-titlebar-height');
});

/** The open layer's own surface: what the test marked, or the menu Base UI drew. */
const LAYER = '.probe-layer, [role=menu]';
const region = (selector: string) => getComputedStyle(document.querySelector(selector)!).getPropertyValue('-webkit-app-region');

/** A rail and a title band as the shell draws them (both drag regions), beside the layer under test. */
async function withBands(layer: ReactNode) {
  await renderWithAppProviders(harness, createElement(Fragment, null,
    createElement('div', { className: 'gg-titlebar' }),
    createElement('nav', { 'data-band': 'rail', className: 'window-drag-region', style: { width: 60, height: 400 } }),
    createElement('div', { 'data-band': 'title', className: '[-webkit-app-region:drag]', style: { height: 40 } }),
    createElement('div', { 'data-band': 'plain', style: { height: 40 } }),
    layer))
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

describe('an open popover or menu turns the window drag regions off, so a click there reaches it', () => {
  it.each([
    ['ui/Popover', () => createElement(Popover.Root, { open: true }, createElement(Popover.Portal, null,
      createElement(Popover.Positioner, null, createElement(Popover.Popup, { className: 'probe-layer' }, 'usage'))))],
    ['ui/Menu', () => createElement(Menu, { x: 120, y: 240, ariaLabel: 'more', children: createElement(MenuItem, null, 'copy') })],
    ['session ui popover', () => createElement(SessionPopover.Popover, { open: true },
      createElement(SessionPopover.PopoverContent, { className: 'probe-layer' }, 'project'))],
  ])('%s: open, nothing drags; closed, the rail and the title band drag again', async (_, layer) => {
    await withBands(layer())
    expect(document.querySelector(LAYER)).not.toBeNull()
    expect([region('[data-band=rail]'), region('[data-band=title]')]).toEqual(['no-drag', 'no-drag'])
    expect(region('.gg-titlebar')).toBe('no-drag')
    expect(region(LAYER)).not.toBe('drag')
    // Only the drag regions are restyled, ❌ every element under <html> (a whole-page style recalculation per open and close).
    expect(region('[data-band=plain]')).not.toBe('no-drag')
    harness.cleanup()
    harness = createReactHarness()
    await withBands(null)
    expect([region('[data-band=rail]'), region('[data-band=title]')]).toEqual(['drag', 'drag'])
  })

  it.each([
    ['drawer', <SessionDrawer.Drawer open><SessionDrawer.DrawerContent>drawer</SessionDrawer.DrawerContent></SessionDrawer.Drawer>],
    ['dialog', <Dialog open><DialogContent>dialog</DialogContent></Dialog>],
    ['attachment dialog', <KitDialog.Root open><KitDialog.Content>attachment</KitDialog.Content></KitDialog.Root>],
    ['sheet', <Sheet onClose={() => undefined} ariaLabel="settings">settings</Sheet>],
  ] as const)('%s leaves only the separate title bar draggable', async (_, layer) => {
    document.documentElement.style.setProperty('--window-titlebar-height', `${WINDOW_TITLEBAR_HEIGHT_PX}px`)
    await withBands(layer)
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
    const backdrop = document.querySelector('.gg-dialog-backdrop, [data-slot=dialog-overlay]')!
    expect(backdrop.getBoundingClientRect().top).toBe(WINDOW_TITLEBAR_HEIGHT_PX)
    expect([region('[data-band=rail]'), region('[data-band=title]'), region('.gg-titlebar')]).toEqual(['no-drag', 'no-drag', 'drag'])
    await withBands(null)
    expect([region('[data-band=rail]'), region('[data-band=title]')]).toEqual(['drag', 'drag'])
  })

  it('restores the title bar when a retained select closes inside a sheet', async () => {
    await page.viewport(1200, 800) // Narrow windows use the native phone picker.
    await withBands(<Sheet onClose={() => undefined} ariaLabel="settings">
      <SettingsSelect id="language" value="auto" options={[{ value: 'auto', label: 'Automatic' }, { value: 'en', label: 'English' }]} onChange={() => undefined} />
    </Sheet>)
    const bands = () => [region('[data-band=rail]'), region('.gg-titlebar')]
    const trigger = document.querySelector<HTMLElement>('#language')!
    for (let i = 0; i < 2; i++) {
      await userEvent.click(trigger)
      await expect.poll(bands).toEqual(['no-drag', 'no-drag'])
      await userEvent.keyboard('{Escape}')
      await expect.poll(bands).toEqual(['no-drag', 'drag'])
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
    await withBands(null)
    expect(bands()).toEqual(['drag', 'drag'])
  })

  it('releases only the hidden or unmounted layer, including a menu over nested scrims', async () => {
    const layers = (shown: boolean, nested: boolean, menu: boolean) => <SurfaceShown shown={shown}>
      <OpenLayer reach="scrim" />
      {nested && <OpenLayer reach="scrim" />}
      {menu && <OpenLayer />}
    </SurfaceShown>
    const bands = () => [region('[data-band=rail]'), region('.gg-titlebar')]
    await withBands(layers(true, true, true))
    expect(bands()).toEqual(['no-drag', 'no-drag'])
    await withBands(layers(true, false, false))
    expect(bands()).toEqual(['no-drag', 'drag'])
    await withBands(layers(false, false, true))
    expect(bands()).toEqual(['drag', 'drag'])
    await withBands(layers(true, false, true))
    expect(bands()).toEqual(['no-drag', 'no-drag'])
    await withBands(null)
    expect(bands()).toEqual(['drag', 'drag'])
  })

  it('marks only the document into which a layer is portaled', async () => {
    const other = document.implementation.createHTMLDocument()
    await withBands(createPortal(<OpenLayer reach="scrim" />, other.body))
    expect(region('[data-band=rail]')).toBe('drag')
    expect(other.documentElement.hasAttribute('data-scrim-open')).toBe(true)
    await withBands(null)
    expect(other.documentElement.hasAttribute('data-scrim-open')).toBe(false)
  })
})
