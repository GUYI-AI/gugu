// @@@keyboard-inset-guard - `--phone-keyboard-inset` is not inherited: it is written only onto the boxes that took a
// keyboard ref (keyboard-inset.ts), so a box whose style reads it without one silently gets 0 and sits under the
// keyboard. Every box a browser case shows that the page's own rules make read it has to be one of those. It is judged
// when the case ends, so a ref that lands a commit after its box appears is not a miss.
import { afterEach, beforeEach, expect } from 'vitest'

const READ = 'var(--phone-keyboard-inset'
function collectReaders(rules: CSSRuleList, parent: string, into: Set<string>) {
  for (const rule of Array.from(rules)) {
    const own = rule instanceof CSSStyleRule ? rule.selectorText : ''
    const selector = !own ? parent : parent ? own.replace(/&/g, `:is(${parent})`) : own
    if (selector && (rule as Partial<CSSStyleRule>).style?.cssText.includes(READ)) into.add(selector)
    if (rule instanceof CSSGroupingRule) collectReaders(rule.cssRules, selector, into)
  }
}

// A sheet is read once: reading every rule again at each change took a noticeable share of the phone cases' time.
const sheetReaders = new WeakMap<CSSStyleSheet, { rules: number; selectors: Set<string> }>()
function readersIn(sheet: CSSStyleSheet) {
  let read = sheetReaders.get(sheet)
  if (read?.rules !== sheet.cssRules.length) {
    read = { rules: sheet.cssRules.length, selectors: new Set() }
    collectReaders(sheet.cssRules, '', read.selectors)
    sheetReaders.set(sheet, read)
  }
  return read.selectors
}

const unregistered = new Map<Element, string>()
function look() {
  const readers = new Set([`[style*="${READ}"]`])
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    for (const selector of readersIn(sheet)) readers.add(selector)
  }
  for (const selector of readers) {
    for (const box of document.querySelectorAll(selector)) {
      if (!box.hasAttribute('data-reads-keyboard')) unregistered.set(box, selector)
    }
  }
}
// After every change, not every frame: a case that ends inside its first frame is judged too.
const observer = new MutationObserver(look)

beforeEach(() => {
  unregistered.clear()
  observer.observe(document, { subtree: true, childList: true, attributes: true })
})
afterEach(() => {
  observer.disconnect()
  look()
  const missed = [...unregistered]
    .filter(([box]) => !box.hasAttribute('data-reads-keyboard'))
    .map(([box, selector]) => `${box.tagName}.${box.getAttribute('class') ?? ''} <- ${selector}`)
  expect(missed, 'boxes that read --phone-keyboard-inset without a keyboard ref (keyboard-inset.ts)').toEqual([])
})
