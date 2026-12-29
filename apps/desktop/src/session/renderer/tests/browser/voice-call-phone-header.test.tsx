import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/components/session-watch/agent-watch.css'
import { createPortal } from 'react-dom'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import { IconButton } from '@/components/ui/IconButton'
import { MoreHorizontal, Phone } from '@/lib/icons'
import { useVoiceCallSlot, VoiceCallSlot } from '@renderer/features/sessions/voice-call/voice-call-slot'

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness.cleanup(); document.documentElement.removeAttribute('data-phone-root') })

function Call() {
  const slot = useVoiceCallSlot('session')
  return slot ? createPortal(<IconButton aria-label="call" data-phone-header-round=""><Phone /></IconButton>, slot) : null
}

it.each([360, 412])('keeps the phone button clear of ⋯ and moves nothing when it comes and goes at %i px', async width => {
  await page.viewport(width, 720)
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.setAttribute('data-phone-shell', '')
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  const show = (call: boolean) => harness.render(<AgentWatchScreen title="Codex" testId="screen" onBack={() => {}} phoneHeaderRow="session" centeredHeader bodyFill
    actions={<><VoiceCallSlot sessionId="session" /><IconButton aria-label="more"><MoreHorizontal /></IconButton></>}>
    {call ? <Call /> : <div />}
  </AgentWatchScreen>)
  const box = (name: string) => document.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!.getBoundingClientRect()
  await show(false)
  const more = box('more')
  await show(true)
  const call = box('call')
  expect([call.width, call.height]).toEqual([44, 44])
  expect(call.right).toBeLessThanOrEqual(more.left)
  expect(box('more')).toEqual(more)
  await show(false)
  expect(box('more')).toEqual(more)
})
