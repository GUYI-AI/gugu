import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ConversationCard } from '@/components/chat/ConversationCard'
import { DetailsRow, DetailsSwitch } from '@/components/details/DetailsParts'
import { Switch } from '@/components/ui/Switch'
import { Switch as SessionSwitch } from '@renderer/lib/ui/switch'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import '@/styles/tokens.css'
import '@renderer/index.css'

it.each([320, 1100])('uses one switch track without overflowing the notification row at %ipx', async width => {
  const harness = createReactHarness()
  const toggle = vi.fn()
  const details = vi.fn()
  await page.viewport(width, 740)
  try {
    await harness.render(<div className="gugu-skin">
      <ConversationCard avatar={null} name="Group" onRename={null} notify={{ on: false, set: toggle }} action={null} onDetails={details} />
      <DetailsRow icon={null} label="Pin" onClick={details} end={<DetailsSwitch on label="Pin" onChange={toggle} />} />
      <SessionSwitch checked onCheckedChange={toggle} aria-label="Automation" />
      <SessionSwitch size="sm" checked disabled onCheckedChange={toggle} aria-label="App" />
      <Switch checked onCheckedChange={toggle} aria-label="Shell" />
    </div>)
    const controls = [...harness.container.querySelectorAll<HTMLElement>('[role="switch"]')]
    expect(controls).toHaveLength(5)
    await act(async () => { await page.elementLocator(controls[0]!).click() })
    expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
    toggle.mockClear()
    controls[1]!.focus()
    await act(async () => { await userEvent.keyboard('{Enter}') })
    expect(toggle).toHaveBeenCalledExactlyOnceWith(false)
    expect(details).not.toHaveBeenCalled()
    toggle.mockClear()
    controls[3]!.click()
    expect(toggle).not.toHaveBeenCalled()
    const row = harness.container.querySelector<HTMLElement>('[data-testid="conversation-card-notify"]')!
    expect(row.offsetHeight).toBe(width === 320 ? 44 : 36)
    for (const control of controls) {
      const track = control.querySelector<HTMLElement>('[data-slot="switch-track"]') ?? control
      expect([track.offsetWidth, track.offsetHeight]).toEqual([32, 20])
      expect([control.offsetWidth, control.offsetHeight]).toEqual(width === 320 ? [44, 44] : [32, 20])
      const box = control.getBoundingClientRect()
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.right).toBeLessThanOrEqual(width)
    }
  } finally { harness.cleanup() }
})

it('keeps session shortcuts out of switch activation, but toggles on plain Space and Enter', async () => {
  const harness = createReactHarness()
  const toggle = vi.fn()
  try {
    await harness.render(<SessionSwitch checked={false} onCheckedChange={(next) => toggle(next)} aria-label="Enabled" />)
    harness.container.querySelector<HTMLElement>('[role="switch"]')!.focus()
    for (const mod of ['Control', 'Alt', 'Meta']) {
      await act(async () => { await userEvent.keyboard('{' + mod + '>}{Enter}{Space}{/' + mod + '}') })
    }
    expect(toggle).not.toHaveBeenCalled()
    for (const key of ['{Space}', '{Enter}']) {
      await act(async () => { await userEvent.keyboard(key) })
      expect(toggle).toHaveBeenCalledExactlyOnceWith(true)
      toggle.mockClear()
    }
  } finally { harness.cleanup() }
})
