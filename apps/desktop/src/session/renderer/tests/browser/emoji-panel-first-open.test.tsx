import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'

// One test in this file on purpose: only the first panel of a page can still be waiting for its code. The desktop width is
// the first test of sticker-library.
it('opens the emoji panel of a phone composer the first time without a loading line', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  setLocalePreference('en-US')
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host)
  let loading = false
  const watch = new MutationObserver(() => { loading ||= !!document.querySelector('span[role="status"]') })
  try {
    root.render(<LocalizationProvider><ChatMessageComposer isGroupChat chatId="first-open" currentUserId="first-open-owner" onSend={async () => {}} /></LocalizationProvider>)
    await expect.element(page.getByTestId('chat-composer-expressions')).toBeVisible()
    watch.observe(document.body, { childList: true, subtree: true })
    await page.getByTestId('chat-composer-expressions').click()
    await expect.element(page.getByRole('heading', { name: 'All emoji' })).toBeVisible()
    expect(loading).toBe(false)
  } finally { watch.disconnect(); root.unmount(); host.remove(); document.documentElement.removeAttribute('data-phone-shell') }
})
