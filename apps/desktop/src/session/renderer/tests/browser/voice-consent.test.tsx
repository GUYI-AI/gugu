import { createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { SessionModalHost } from '@/components/SessionModalHost'
import { VoiceChatComposer } from '@/components/chat/VoiceChatComposer'
import { applyLocalePreference, getLocaleSnapshot } from '@/i18n/runtime'
import { publishRendererSession } from '@/lib/sessionPublication'
import { modalStore } from '@renderer/lib/modal/modal-store'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const microphone = vi.hoisted(() => vi.fn(async () => ({ stop: async () => {} })))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: microphone }))
vi.mock('@/lib/ownSettings', async original => ({
  ...await original<object>(), readOwnSettings: async () => ({}), updateOwnSettingsKey: async () => ({}),
}))
const language = getLocaleSnapshot().preference
let root: Root | undefined, host: HTMLDivElement | undefined
afterEach(() => {
  modalStore.closeModal(); root?.unmount(); host?.remove(); microphone.mockClear()
  document.documentElement.removeAttribute('data-phone-root')
  publishRendererSession('SIGNED_OUT', null); applyLocalePreference(language, false)
})

it.each([
  ['zh-CN', false, '开始语音输入？', '取消', '开始', '查看《隐私政策》', '/zh/privacy.html#voice'],
  ['en-US', true, 'Start voice input?', 'Cancel', 'Start', 'Privacy Policy', '/en/privacy.html#voice'],
] as const)('asks once in %s (phone=%s), then records at the caret without focusing the editor', async (locale, mobile, title, no, yes, policy, path) => {
  await page.viewport(mobile ? 390 : 1024, 844)
  applyLocalePreference(locale, false)
  publishRendererSession('SIGNED_IN', { access_token: 'fixture-not-a-credential', user: { id: `me-${locale}` } } as Session)
  const editor = createRef<PromptEditorRef>()
  host = document.body.appendChild(document.createElement('div'))
  if (mobile) host.setAttribute('data-phone-shell', '')
  document.documentElement.toggleAttribute('data-phone-root', mobile)
  host.style.cssText = 'position:fixed;inset:auto 12px 8px;'
  root = createRoot(host)
  root.render(<SessionLocalizationProvider>
    <VoiceChatComposer mobile={mobile} editorApiRef={editor} onSubmit={() => {}}
      createVoiceAccess={() => ({ connect: () => new Promise(() => {}), dispose: () => {} })} />
    <SessionModalHost />
  </SessionLocalizationProvider>)
  const mic = () => host!.querySelector<HTMLButtonElement>('[data-voice-microphone]')
  await until('microphone control', () => !!mic())
  const focused = vi.fn()
  host.addEventListener('focusin', event => { if ((event.target as HTMLElement).isContentEditable) focused() })
  mic()!.click()
  const dialog = page.getByRole('dialog', { name: title })
  await expect.element(dialog).toBeVisible()
  // A key hint such as Ctrl+Enter is for a keyboard: none on a phone.
  const hint = dialog.element().querySelector<HTMLElement>('[data-slot="shortcut"]')!
  expect(hint.getClientRects().length > 0).toBe(!mobile)
  // Reading the policy opens its page outside; it neither closes the question nor answers it.
  expect(dialog.element().contains(document.activeElement)).toBe(true)
  expect(document.activeElement!.tagName).not.toBe('A')
  const opened: string[] = []
  const outside = (event: MouseEvent) => {
    const link = (event.target as HTMLElement).closest('a')
    if (link && !event.defaultPrevented && link.target === '_blank') { event.preventDefault(); const url = new URL(link.href); opened.push(url.pathname + url.hash) }
  }
  window.addEventListener('click', outside)
  await dialog.getByRole('link', { name: policy, exact: true }).click()
  window.removeEventListener('click', outside)
  expect(opened).toEqual([path])
  await new Promise(resolve => setTimeout(resolve, 300))
  await expect.element(dialog).toBeVisible()
  expect(microphone).not.toHaveBeenCalled()
  await dialog.getByRole('button', { name: no, exact: true }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(microphone).not.toHaveBeenCalled()
  mic()!.click()
  await expect.element(dialog).toBeVisible()
  await dialog.getByRole('button', { name: yes }).click()
  await until('recording', () => !!host!.querySelector('[data-slot="composer-voice-row"]'))
  await expect.element(dialog).not.toBeInTheDocument()
  expect(microphone).toHaveBeenCalledOnce()
  expect(focused).not.toHaveBeenCalled()
})
