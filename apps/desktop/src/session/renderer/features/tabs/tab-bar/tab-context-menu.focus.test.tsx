// @vitest-environment jsdom
import { act, type ReactNode, type Ref } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TabContextMenu } from './tab-context-menu'
import type { TabHost } from '../core/tab-host'
import type { ResolvedTab, TabViewContext } from '../core/tab-provider'

const menu = vi.hoisted(() => ({
  change: undefined as undefined | ((open: boolean, details: { reason: string }) => void),
  finalFocus: undefined as undefined | (() => HTMLElement | false),
}))
vi.mock('@/components/ui/Menu', () => ({
  ContextMenu: {
    Root: ({ children, onOpenChange }: { children: ReactNode; onOpenChange: typeof menu.change }) => {
      menu.change = onOpenChange
      return children
    },
    Trigger: ({ children, ref }: { children: ReactNode; ref: Ref<HTMLDivElement> }) => <div ref={ref}>{children}</div>,
    Content: ({ finalFocus }: { finalFocus: typeof menu.finalFocus }) => { menu.finalFocus = finalFocus; return null },
  },
  MenuFold: () => null,
  MenuItem: () => null,
  MenuSeparator: () => null,
}))

it('returns the focused tab only on Escape, not after executing a command or when the tab is gone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const elem = document.createElement('div')
  document.body.append(elem)
  const root = createRoot(elem)
  const tab = { tabId: 'fake' } as ResolvedTab
  const host = { resolvedTabs: [tab], inSplitLayout: false, tabWindowOpener: () => undefined } as unknown as TabHost
  try {
    await act(async () => root.render(
      <TabContextMenu tab={tab} host={host} ctx={{} as TabViewContext}><button type="button">Synthetic tab</button></TabContextMenu>,
    ))
    const trigger = elem.querySelector('button')!
    trigger.focus()
    menu.change!(true, { reason: 'trigger-press' })
    menu.change!(false, { reason: 'escape-key' })
    expect(menu.finalFocus!()).toBe(trigger)

    menu.change!(true, { reason: 'trigger-press' })
    menu.change!(false, { reason: 'item-press' })
    expect(menu.finalFocus!()).toBe(false)

    menu.change!(true, { reason: 'trigger-press' })
    elem.remove()
    menu.change!(false, { reason: 'escape-key' })
    expect(menu.finalFocus!()).toBe(false)
  } finally {
    await act(async () => root.unmount())
    elem.remove()
    vi.unstubAllGlobals()
  }
})
