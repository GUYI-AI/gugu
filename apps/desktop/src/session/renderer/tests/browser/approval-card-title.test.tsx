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

it.each([375, 560])('at %ipx a wrapped title keeps its own column beside the icon, whose first line it shares', async width => {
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
  const heading = card()!.querySelector('h3')!
  const text = document.createRange()
  text.selectNodeContents(heading)
  const lines = [...text.getClientRects()]
  const tile = card()!.querySelector('svg')!.parentElement!.getBoundingClientRect()
  const note = card()!.querySelector('textarea')!.getBoundingClientRect()
  expect(lines.length).toBeGreaterThan(1)
  // The icon tile stands on the card's content edge; every line of the title starts 12px after it.
  expect(Math.abs(tile.left - note.left)).toBeLessThanOrEqual(0.5)
  for (const line of lines) expect(line.left - tile.right).toBeCloseTo(12, 0)
  expect(Math.abs((tile.top + tile.bottom) / 2 - (lines[0]!.top + lines[0]!.bottom) / 2)).toBeLessThanOrEqual(1)
  // The stop key is last in the head, 28px, its square (8px in) ending on the last row's right edge.
  const stop = card()!.querySelector('button[aria-label="Stop generation"]')!
  const key = stop.getBoundingClientRect()
  expect(card()!.querySelector('.gg-ask-head')!.lastElementChild).toBe(stop)
  expect([key.width, key.height]).toEqual([28, 28])
  const allow = card()!.querySelector('[data-option-kind="allow_once"]')!.getBoundingClientRect()
  expect(Math.abs(key.right - 8 - allow.right)).toBeLessThanOrEqual(0.5)
})

// A line clamp counts a path with no space in it as one line, however far it wraps.
it('folds a path with nowhere to break after three lines, and offers the rest', async () => {
  await page.viewport(400, 800)
  setLocalePreference('en-US')
  container = document.body.appendChild(document.createElement('div'))
  container.className = 'gugu-skin'
  container.style.width = '375px'
  root = createRoot(container)
  await act(async () => root!.render(<SessionLocalizationProvider>
    <ChatComposer agentName="Agent" mobile onSubmit={() => {}} onResolvePermission={() => {}}
      permissionRequest={{ requestId: 'r', title: 'Read summary.csv', about: 'read', detail: `/private/${'working-copies-and-exports/'.repeat(12)}summary.csv`,
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] }} />
  </SessionLocalizationProvider>))
  const code = () => container!.querySelector<HTMLElement>('.gg-ask-code code')
  const more = () => container!.querySelector<HTMLButtonElement>('.gg-ask-more')!
  await until('the path is folded', () => !!code() && !more().hidden)
  const line = parseFloat(getComputedStyle(code()!).lineHeight)
  expect(code()!.clientHeight).toBeLessThanOrEqual(line * 3 + 1)
  await act(async () => more().click())
  expect(code()!.clientHeight).toBeGreaterThan(line * 3 + 1)
})

it('draws the generic icon for a kind a newer computer names', async () => {
  setLocalePreference('en-US')
  container = document.body.appendChild(document.createElement('div'))
  container.className = 'gugu-skin'
  root = createRoot(container)
  await act(async () => root!.render(<SessionLocalizationProvider>
    <ChatComposer agentName="Agent" onSubmit={() => {}} onResolvePermission={() => {}}
      permissionRequest={{ requestId: 'r', title: 'Something new', about: 'a-newer-kind' as never,
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }} />
  </SessionLocalizationProvider>))
  await until('the card is drawn', () => !!container!.querySelector('[data-slot="composer-permission-request"] .gg-ask-tile svg'))
  expect(container.querySelector('.gg-ask-title')!.textContent).toBe('Something new')
})
