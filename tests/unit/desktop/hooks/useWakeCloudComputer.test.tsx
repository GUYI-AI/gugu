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

function LostHeader() {
  const { issue, retry } = useCloudComputerWake({ device_id: 'host', cloud_computer: 'asleep' })
  return <CloudWakeAction credit={null} final={issue?.kind === 'computer_lost'} retry={issue ? retry : undefined} />
}

it('offers no retry for a cloud computer the provider reclaimed', async () => {
  const { CloudComputerWakeError } = await import('@gugu/core/cloud/cloudComputer')
  wake.mockReset().mockRejectedValueOnce(new CloudComputerWakeError('failed', 'Cloud host failed', 'computer_lost'))
  const page = createReactHarness()
  try {
    await act(async () => { await page.render(<LostHeader />) })
    expect(wake).toHaveBeenCalledTimes(1)
    expect(page.container.querySelector('[data-testid="agent-watch-cloud-computer-retry"]')).toBeNull()
    expect(page.container.querySelector('button')).toBeNull()
  } finally { page.cleanup() }
})

function TypingPage({ known }: { known: boolean }) {
  const { wakeOnEdit } = useCloudComputerWake({ device_id: 'host', ...(known && { cloud_computer: 'asleep' }) })
  return <button type="button" onClick={wakeOnEdit}>type</button>
}

it('wakes a computer that fell asleep with the page open once the person types', async () => {
  wake.mockReset().mockResolvedValue(undefined)
  const page = createReactHarness()
  try {
    await page.render(<TypingPage known={false} />)
    await page.render(<TypingPage known />)
    expect(wake).not.toHaveBeenCalled()
    await act(async () => { page.container.querySelector('button')!.click() })
    expect(wake).toHaveBeenCalledTimes(1)
  } finally { page.cleanup() }
})
