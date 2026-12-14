// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { CloudWakeAction } from '@/components/session-watch/CloudWakeAction'
import { useCloudComputerWake } from '@/hooks/useWakeCloudComputer'
import { createReactHarness } from '../../../support/testHarness'

const wake = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/cloudComputer', () => ({ wakeCloudComputer: wake }))

function Header({ known }: { known: boolean }) {
  const { dropped, retry } = useCloudComputerWake({ device_id: 'host', ...(known && { cloud_computer: 'asleep' }) })
  return <CloudWakeAction credit={null} retry={dropped ? retry : undefined} />
}

it('offers a manual wake when a failed presence read recovers without waking on a refresh', async () => {
  const page = createReactHarness()
  const retry = () => page.container.querySelector<HTMLButtonElement>('[data-testid="agent-watch-cloud-computer-retry"]')
  try {
    await page.render(<Header known={false} />)
    expect(retry()).toBeNull()
    await page.render(<Header known />)
    expect(wake).not.toHaveBeenCalled()
    expect(retry()).not.toBeNull()
    await act(async () => { retry()!.click() })
    expect(wake).toHaveBeenCalledTimes(1)
    // A successful request can precede the new device state.
    await page.render(<Header known />)
    expect(retry()).toBeNull()
  } finally { page.cleanup() }
})
