import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { ConversationCard } from '@/components/chat/ConversationCard'
import { DetailsRow, DetailsSwitch } from '@/components/details/DetailsParts'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

it.each(['conversation', 'details'])('holding Space on a %s switch toggles once, on release', async (kind) => {
  const harness = createReactHarness()
  const toggle = vi.fn()
  try {
    await harness.render(kind === 'conversation'
      ? <ConversationCard avatar={null} name="Group" onRename={null} notify={{ on: false, set: toggle }} action={null} onDetails={vi.fn()} />
      : <DetailsRow icon={null} label="Pin" onClick={() => toggle(true)} end={<DetailsSwitch on={false} label="Pin" onChange={toggle} />} />)
    const control = harness.container.querySelector<HTMLButtonElement>('[role="switch"]')!
    control.focus()
    await act(async () => { await userEvent.keyboard('{Space>3}') })
    const held = toggle.mock.calls.length
    await act(async () => { await userEvent.keyboard('{/Space}') })
    expect(held).toBe(0)
    expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
    toggle.mockClear()
    control.closest<HTMLElement>('[role="button"]')!.focus()
    await act(async () => { await userEvent.keyboard('{Enter}') })
    expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
  } finally { harness.cleanup() }
})
