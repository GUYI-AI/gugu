// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalCard, MessageProvider } from '@gugu/session-ui/react/components'

const request = { requestId: 'r1', title: 'Run a command', detail: 'git push', options: [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
] }

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterEach(() => { document.body.innerHTML = '' })

// The card takes the composer's place, stop key included, and a phone has no Esc: the card carries the stop itself.
describe('the stop key on a pending approval', () => {
  async function render(onStop?: () => void) {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(<MessageProvider locale="en-US" translate={key => key}>
      <ApprovalCard mobile queueCount={3} request={request} onResolve={() => {}} onStop={onStop} />
    </MessageProvider>))
    return { host, unmount: () => act(() => root.unmount()), stop: () => host.querySelector<HTMLButtonElement>('button[aria-label="composer.stopGeneration"]') }
  }

  it('stops the turn from the phone card, last in its head after the queue count', async () => {
    const onStop = vi.fn()
    const { host, unmount, stop } = await render(onStop)
    expect(host.querySelector('.gg-ask-head')!.lastElementChild).toBe(stop())
    await act(async () => stop()!.click())
    expect(onStop).toHaveBeenCalledOnce()
    await unmount()
  })

  it('is not there where the turn cannot be stopped', async () => {
    const { unmount, stop } = await render()
    expect(stop()).toBeNull()
    await unmount()
  })
})
