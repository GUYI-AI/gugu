// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { AgentSharePopover } from '@/components/sessionpage/AgentSharePopover'
import { platform } from '@/platform'
import { clickElement, createReactHarness } from '../../../support/testHarness'

vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/components/ui/Popover', () => {
  const layer = ({ children }: { children: ReactNode }) => children
  return { Popover: { Root: layer, Portal: layer, Positioner: layer, Popup: layer } }
})

it('replaces a clipboard failure with success and keeps the renewed feedback until its own timeout', async () => {
  const harness = createReactHarness()
  const write = vi.spyOn(platform, 'writeClipboardText')
    .mockRejectedValueOnce(new Error('Clipboard refused the copy'))
    .mockResolvedValueOnce(undefined)
  vi.useFakeTimers()
  try {
    await harness.render(<AgentSharePopover
      name="Agent" guguNumber={12345} agentUserId="agent" inviteUrl={null} anchor={() => null}
      onOpenPoster={() => {}} onMakePublic={async () => {}} onClose={() => {}}
    />)
    const row = harness.container.querySelector<HTMLButtonElement>('[data-share-row="guguNumber"]')!
    const value = row.querySelector('[aria-live]')!

    await clickElement(row)
    expect(row.dataset.copyState).toBe('failed')
    expect(value.textContent).toBe('Clipboard refused the copy')
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })

    await clickElement(row)
    expect(row.dataset.copyState).toBe('copied')
    expect(value.textContent).toBe('agentShare.copied')
    expect(write.mock.calls).toEqual([['12345'], ['12345']])
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(row.dataset.copyState).toBe('copied')
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })
    expect(row.dataset.copyState).toBe('idle')
    expect(value.textContent).toBe('12345')
  } finally {
    harness.cleanup()
    vi.useRealTimers()
    write.mockRestore()
  }
})
