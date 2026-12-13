import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const style = readFileSync('apps/desktop/preinstalled-apps/workspace/style.css', 'utf8')

it('sets minimum height and body text for workspace toolbar buttons only on touch', () => {
  const touchRule = [...style.matchAll(/@media \(hover: none\) and \(pointer: coarse\) \{\n([\s\S]*?)\n\}/g)]
    .map(match => match[1]).join('\n')
  expect(touchRule).toMatch(/\.files-toolbar button, \.pick-bar button\s*\{\s*min-height:\s*44px;\s*font-size:\s*var\(--em-font-body\);\s*\}/)
  expect(touchRule).toMatch(/\.files-toolbar > :is\(#search-toggle, #new-doc\)\s*\{\s*min-height:\s*44px;/)
})
