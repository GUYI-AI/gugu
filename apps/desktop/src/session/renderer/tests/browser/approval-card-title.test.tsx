import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { setLocalePreference } from '@/i18n'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root | null = null
let container: HTMLDivElement | null = null
afterEach(() => { root?.unmount(); container?.remove(); root = null; container = null })

// A command title long enough to wrap on a phone and on a desktop pane.
const title = "/bin/bash -lc 'mkdir -p /root/pwa-work/a-very-long-directory-name-used-to-check-how-the-approval-title-wraps-on-a-narrow-phone-screen && ls /root/pwa-work'"

it.each([375, 560])('at %ipx a wrapped title starts with its icon on the first line, wraps back to the edge of the card\'s content, and its controls follow that line', async width => {
  await page.viewport(Math.max(width, 400), 800)
  setLocalePreference('en-US')
  container = document.body.appendChild(document.createElement('div'))
  container.className = 'gugu-skin'
  container.style.width = `${width}px`
  root = createRoot(container)
  await act(async () => root!.render(<SessionLocalizationProvider>
    <ChatComposer agentName="Agent" mobile={width === 375} onSubmit={() => {}} onResolvePermission={() => {}} onStop={() => {}}
      permissionRequest={{ requestId: 'r', title, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] }} />
  </SessionLocalizationProvider>))
  const card = () => container!.querySelector<HTMLElement>('[data-slot="composer-permission-request"]')
  await until('the approval card is laid out', () => (card()?.getBoundingClientRect().height ?? 0) > 0)
  const heading = [...card()!.querySelectorAll('span')].find(item => item.textContent === title)!
  const text = document.createRange()
  text.selectNodeContents([...heading.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!)
  const lines = [...text.getClientRects()]
  const icon = card()!.querySelector('svg')!.getBoundingClientRect()
  const content = card()!.querySelector('textarea')!.getBoundingClientRect()
  expect(lines.length).toBeGreaterThan(1)
  // The icon shares the content's left edge; the wrapped lines come back to that edge too.
  expect(Math.abs(icon.left - content.left)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(lines.at(-1)!.left - content.left)).toBeLessThanOrEqual(0.5)
  // Centred on the first line, not on the whole wrapped block.
  expect(Math.abs((icon.top + icon.bottom) / 2 - (lines[0]!.top + lines[0]!.bottom) / 2)).toBeLessThanOrEqual(1)
  expect(lines[0]!.left - icon.right).toBeCloseTo(6, 0)
  if (width === 375) return
  // Desktop's ✕ follows the first line too, on the icon's centre line.
  const stop = card()!.querySelector('button[aria-label="Stop generation"]')!.getBoundingClientRect()
  expect(Math.abs((stop.top + stop.bottom) / 2 - (lines[0]!.top + lines[0]!.bottom) / 2)).toBeLessThanOrEqual(1)
})
