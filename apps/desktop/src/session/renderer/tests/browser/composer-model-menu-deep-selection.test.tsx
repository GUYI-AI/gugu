import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

/**
 * A harness can report a long catalog (OpenCode with a Hugging Face key: 120 rows). With a row far down the list
 * selected, the menu opened as a few-pixel strip under the trigger and stayed that way on every later open.
 * Focusing that row on open scrolled the page before the popup was placed, so the popup was placed below the trigger,
 * where there is no room, and the combobox keeps the side it was placed on. What scrolled is the clipping box the
 * popup portals into (in the app, the session frame's `overflow: hidden` host), so the test portals into one too.
 * Control: a row at the top of the list opens the same menu above the trigger.
 */
const MODELS = Object.fromEntries(
  Array.from({ length: 150 }, (_, i) => [`hf/model-${i}`, { name: `Hugging Face/Model ${i}` }])
)

let root: Root | null = null
let container: HTMLDivElement | null = null
let layer: HTMLDivElement | null = null

const panel = () => document.querySelector<HTMLElement>('[data-slot="combobox-content"]')
const trigger = () => document.querySelector<HTMLElement>('[data-testid="composer-model-trigger"]')!

async function render(selectedModel: string) {
  root!.render(
    <UiPortalContainerProvider value={layer}>
      <SessionLocalizationProvider>
        <ChatComposer modelOptions={MODELS} selectedModel={selectedModel} onModelChange={() => {}} onSubmit={() => {}} onStop={() => {}} />
      </SessionLocalizationProvider>
    </UiPortalContainerProvider>
  )
  await until('composer model trigger mounted', () => document.querySelector('[data-testid="composer-model-trigger"]') != null)
}

async function openAndRead() {
  let scrolled = 0
  // The box's own scroll only (the list scrolling to its selected row is expected). It is transient: the box clamps
  // back once the panel is height-limited, before a scroll event reads it, so sample it as the panel is placed.
  const sample = () => { scrolled = Math.max(scrolled, container!.scrollTop) }
  const watch = new MutationObserver(sample)
  watch.observe(layer!, { subtree: true, childList: true, attributes: true })
  await userEvent.click(trigger())
  await until('model panel placed', () => {
    const p = panel()
    return !!p?.dataset.side && p.querySelectorAll('[role="option"]').length === 150
  })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const p = panel()!
  const box = p.getBoundingClientRect()
  const selected = p.querySelector<HTMLElement>('[data-selected]')!.getBoundingClientRect()
  watch.disconnect()
  const frameScroll = Math.max(scrolled, container!.scrollTop)
  return { side: p.dataset.side, height: box.height, frameScroll, selectedInside: selected.top >= box.top - 1 && selected.bottom <= box.bottom + 1 }
}

describe('model menu with a selected row far down a long list', () => {
  beforeEach(async () => {
    await page.viewport(1280, 900)
    container = document.createElement('div')
    container.className = 'emlight gugu-skin bg-background'
    // A window-sized clipping box: the composer at its bottom (the new-agent view), the popup layer inside it.
    container.style.cssText = 'position: fixed; inset: 0; overflow: hidden;'
    const view = document.createElement('div')
    view.style.cssText = 'height: 100%; display: flex; flex-direction: column; justify-content: flex-end;'
    layer = document.createElement('div')
    container.append(view, layer)
    document.body.classList.add('emlight', 'gugu-skin')
    document.body.appendChild(container)
    root = createRoot(view)
  })

  afterEach(() => {
    root?.unmount()
    container?.remove()
    root = null
    container = null
    layer = null
  })

  it('opens above the trigger with room for rows, showing the selected row', async () => {
    await render('hf/model-120')
    const first = await openAndRead()
    // Only the list scrolls to the selected row; the box around the composer never moves.
    expect(first).toEqual({ side: 'top', height: expect.any(Number), frameScroll: 0, selectedInside: true })
    expect(first.height).toBeGreaterThan(100)

    await userEvent.keyboard('{Escape}')
    await until('model panel closed', () => panel() == null)
    expect(await openAndRead()).toMatchObject({ side: 'top', frameScroll: 0, selectedInside: true })
  })

  it('control: a selected row at the top opens above the trigger', async () => {
    await render('hf/model-0')
    const read = await openAndRead()
    expect(read.side).toBe('top')
    expect(read.height).toBeGreaterThan(100)
  })
})
