import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createRoot } from 'react-dom/client'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { MarketDetailCard, MarketDetailDialog } from '@renderer/features/apps/panel/market-detail-dialog'
import { MarketDevicePicker } from '@renderer/features/apps/panel/market-detail-devices'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { Button } from '@renderer/lib/ui/button'
import { Sheet, PAGE_MODAL_FRAME } from '@/components/ui/Sheet'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

function Devices({ count, connect }: { count: number; connect: (index: number) => void }) {
  const [open, setOpen] = useState(false)
  const rows = Array.from({ length: count }, (_, index) => ({
    id: String(index), name: 'Device ' + (index + 1), state: 'available' as const, detail: '', start: () => connect(index),
    machine: { id: String(index), label: 'Device ' + (index + 1), isLocal: false, isOnline: true, platform: 'linux' },
  }))
  return <MarketDevicePicker open={open} onOpenChange={setOpen} rows={rows} action="connect" />
}

const byId = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!

it.each([[1, 898], [6, 898], [18, 898], [18, 460]])('keeps %i devices usable on a short card in a %i px viewport', async (count, height) => {
  await page.viewport(1440, height)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const connect = vi.fn()
  const close = vi.fn()
  try {
    root.render(<SessionLocalizationProvider>
      <Sheet {...PAGE_MODAL_FRAME} ariaLabel="Market" onClose={close}>
        <MarketDetailDialog titleId="connector" onClose={close}>
          <MarketDetailCard titleId="connector" name="GitHub" icon={null} subtitle="Work on GitHub issues and PRs"
            actions={<Button>Connect</Button>} devices={<Devices count={count} connect={connect} />} />
        </MarketDetailDialog>
      </Sheet>
    </SessionLocalizationProvider>)
    await until('connector details open', () => !!byId('market-detail-dialog'))
    await waitForEntranceSettled(byId('market-detail-dialog'))
    const trigger = byId('market-detail-other-devices')
    await userEvent.click(trigger)
    await until('device list opens', () => !!byId('market-detail-device-picker'))
    const popup = byId('market-detail-device-picker')
    await waitForEntranceSettled(popup)
    const rows = popup.querySelectorAll<HTMLElement>('[data-device-id]')
    const submit = byId('market-detail-install-selected')
    expect(rows).toHaveLength(count)
    const list = popup.querySelector('ul')!.parentElement!
    const bounds = list.getBoundingClientRect()
    const menu = popup.getBoundingClientRect()
    const anchor = trigger.getBoundingClientRect()
    expect(menu.top >= anchor.bottom - 1 || menu.bottom <= anchor.top + 1).toBe(true)
    expect(menu.top).toBeGreaterThanOrEqual(0)
    expect(menu.bottom).toBeLessThanOrEqual(window.innerHeight)
    // A fixed footer must leave enough space to see and tick whole rows, even when search is present.
    expect(bounds.height).toBeGreaterThanOrEqual(rows[0]!.getBoundingClientRect().height * Math.min(count, 3) - 1)
    if (count === 18) expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    const last = rows[count - 1]!
    list.scrollTop = list.scrollHeight
    await until('last device visible', () => last.getBoundingClientRect().bottom <= bounds.bottom + 1)
    expect(submit.getBoundingClientRect().top).toBeGreaterThanOrEqual(bounds.bottom - 1)
    await userEvent.click(last.querySelector<HTMLElement>('[role="checkbox"]')!)
    await userEvent.click(submit)
    expect(connect).toHaveBeenCalledExactlyOnceWith(count - 1)
    expect(close).not.toHaveBeenCalled()
  } finally {
    root.unmount()
    host.remove()
  }
})
