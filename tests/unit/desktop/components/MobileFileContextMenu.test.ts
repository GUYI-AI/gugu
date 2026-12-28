// @vitest-environment jsdom
import { act, Fragment } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ContentContextMenuHost } from '@/components/ContentContextMenuHost'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { bindFileViewerMenu } from '@/components/preview/file-viewer-menu'
import { createNode, createReactHarness, clickElement } from '../../../support/testHarness'

vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => true, readMobileShell: () => true }))
vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US' } }) }))
const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/resourceActions', () => ({
  resourceMenuItems: () => [{ id: 'copy-resource-url', label: 'Copy gugu URL' }, { id: 'send-resource-url', label: 'Copy URL & send to…' }],
  runResourceAction: run,
}))
const quote = vi.fn()
const resource = { kind: 'file', target: { kind: 'file', itemId: 'one' } } as const
let harness: ReturnType<typeof createReactHarness>
const items = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
const more = () => harness.container.querySelector<HTMLElement>('button[aria-haspopup="menu"]')
const render = (mobile = true, bind = true) => harness.render(createNode(Fragment, null,
  createNode(ContentContextMenuHost),
  createNode(MessageFilePreviewPanel, {
    file: { fileName: 'fixture.txt', sizeBytes: 22, mimeType: 'text/plain' }, mobile, kind: 'text', loading: false, content: 'Precise file selection', onClose: () => {},
    viewerRef: bind ? (element: HTMLElement | null) => element ? bindFileViewerMenu(element, () => ({ quote, resource }), error => { throw error }) : undefined : undefined,
  }),
))
beforeEach(async () => {
  quote.mockClear()
  run.mockClear()
  harness = createReactHarness()
  await render()
})
afterEach(async () => {
  vi.useRealTimers()
  await harness.cleanup()
  document.getSelection()?.removeAllRanges()
})

it.each([false, true])('leaves the whole long press to native selection (already selected: %s)', async selected => {
  const body = harness.container.querySelector('[data-file-selection] pre')!
  vi.useFakeTimers()
  await act(async () => {
    body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }))
    if (selected) document.getSelection()!.selectAllChildren(body)
    vi.advanceTimersByTime(650)
  })
  expect(items()).toHaveLength(0)
  for (const name of ['contextmenu', 'touchend']) expect(body.dispatchEvent(new Event(name, { bubbles: true, cancelable: true }))).toBe(true)
  if (selected) expect(document.getSelection()!.toString()).toContain('Precise file selection')
})

it.each(['quote-file', 'copy-resource-url', 'send-resource-url'])('routes %s from ⋯ to the whole file, not the selection', async action => {
  document.getSelection()!.selectAllChildren(harness.container.querySelector('[data-file-selection]')!)
  expect(more()).toBeTruthy()
  await clickElement(more()!)
  expect(items().map(node => node.textContent)).toEqual(['Quote File', 'Copy gugu URL', 'Copy URL & send to…'])
  await clickElement(items()[['quote-file', 'copy-resource-url', 'send-resource-url'].indexOf(action)])
  if (action === 'quote-file') expect(quote).toHaveBeenCalledExactlyOnceWith(null)
  else expect(run).toHaveBeenCalledExactlyOnceWith(action, resource)
})

it('does not apply a captured action to a replacement file', async () => {
  expect(more()).toBeTruthy()
  await clickElement(more()!)
  const next = vi.fn()
  const unbind = bindFileViewerMenu(harness.container.querySelector('aside')!, () => ({ quote: next }), vi.fn())
  await clickElement(items()[0])
  expect(quote).not.toHaveBeenCalled()
  expect(next).not.toHaveBeenCalled()
  unbind()
})

it('offers no new trigger on desktop or without a file binding', async () => {
  await render(false)
  // The desktop has its own ⋯ for the file's actions.
  expect(more()?.dataset.slot).toBe('dropdown-menu-trigger')
  await render(true, false)
  expect(more()).toBeNull()
})
