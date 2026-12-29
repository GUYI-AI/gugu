/**
 * A finger leaves `:hover` on what it tapped, so the shared Button styles its hover only where the pointer can hover.
 * With a mouse nothing changes, including for the links that switch the ghost fill off. Real Chromium, real tokens.
 */
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { Button } from '@/components/ui/Button'
import { InlineAction } from '@/components/settings/addServer/InlineAction'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root | null = null
afterEach(() => { root?.unmount(); root = null; document.body.replaceChildren() })

function mount() {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  flushSync(() => root!.render(<>
    <Button variant="ghost">Ghost</Button>
    <InlineAction onClick={() => {}}>Inline</InlineAction>
  </>))
  return [...host.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement]
}

/** Style rules that would match `element` under the pointer while not sitting in a `(hover: hover)` block. */
function hoverRulesForTouch(element: Element) {
  const found: string[] = []
  const walk = (rules: CSSRuleList, gated: boolean, parent: string) => {
    for (const rule of rules) {
      const inGate = gated || rule instanceof CSSMediaRule && rule.conditionText.includes('(hover: hover)')
      const selector = rule instanceof CSSStyleRule ? rule.selectorText.replace(/(?<!\\)&/g, () => parent) : parent
      // Only a rule that declares something counts: the media block may be nested inside the `:hover` rule.
      const declares = ((rule as CSSStyleRule).style?.length ?? 0) > 0
      if (declares && !inGate && /(?<!\\):hover/.test(selector) && /^\.(hover|\\\[\\&\\:hover)/.test(selector)
        && element.matches(selector.replace(/(?<!\\):hover/g, ''))) found.push(selector)
      if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules, inGate, selector)
    }
  }
  for (const sheet of document.styleSheets) walk(sheet.cssRules, false, '')
  return found
}

it('keeps the button hover behind a pointer that can hover', () => {
  for (const button of mount()) expect(hoverRulesForTouch(button), button.textContent!).toEqual([])
})

it('still fills a ghost button under a mouse, and leaves an inline action clear', async () => {
  const [ghost, inline] = mount()
  await userEvent.hover(ghost)
  await expect.poll(() => getComputedStyle(ghost).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  await userEvent.hover(inline)
  await expect.poll(() => getComputedStyle(inline).textDecorationLine).toBe('underline')
  await expect.poll(() => getComputedStyle(inline).backgroundColor).toBe('rgba(0, 0, 0, 0)')
})
