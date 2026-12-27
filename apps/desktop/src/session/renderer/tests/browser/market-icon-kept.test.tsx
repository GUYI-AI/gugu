// A market icon from another site is drawn from its address once; every later draw is from this device's copy.
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/replica'
import { keepMarketIcon, marketIcon } from '@/lib/files/webImage'
import { MarketAppIcon } from '@renderer/features/apps/panel/market-app-icon'
import { SkillFace } from '@renderer/features/apps/skill-market/SkillMarket'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const fetched = vi.fn(async (_url: string) => new Blob([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], { type: 'image/png' }))
vi.mock('@/platform', async original => {
  const real = await original<{ platform: object }>()
  return { ...real, platform: { ...real.platform, fetchWebImage: (url: string) => fetched(url) } }
})

let harness: ReturnType<typeof createReactHarness> | undefined
const leave = () => { harness?.cleanup(); harness = undefined }
afterEach(async () => { leave(); queryClient.clear(); fetched.mockClear(); await caches.delete('gugu-attachments-v1') })

const drawn = () => document.querySelector<HTMLImageElement>('.mk-market-extension-icon > img[data-loaded="true"]')
const show = async (address: string, kept: boolean) => {
  harness = createReactHarness()
  await act(async () => harness!.render(<MarketAppIcon name="Skill" iconUrl={address} kept={kept} />))
  await until('the icon is drawn', () => drawn() !== null)
  return drawn()!.getAttribute('src')!
}

describe('market icons from other sites', () => {
  it('reads the address once, then draws the kept copy', async () => {
    const address = `data:image/png;base64,${PNG}`
    expect(await show(address, true)).toBe(address)
    await until('the bytes are kept', () => { const kept = marketIcon.peek(address); return kept.state === 'value' && kept.value.startsWith('blob:') })
    leave()
    expect(await show(address, true)).toMatch(/^blob:/)
    // As after a restart: nothing in memory, the copy is still on the device.
    leave(); queryClient.clear()
    expect(await show(address, true)).toMatch(/^blob:/)
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  // Cards of one publisher all start from the address, and each says so when its picture loads.
  it('does not read a kept icon again until the copy is a week old', async () => {
    const address = `data:image/png;base64,${PNG}#shared`
    await keepMarketIcon(address)
    await keepMarketIcon(address)
    expect(fetched).toHaveBeenCalledTimes(1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 24 * 3600_000 })
    await keepMarketIcon(address)
    vi.useRealTimers()
    expect(fetched).toHaveBeenCalledTimes(2)
  })

  it('draws a publisher’s face by the address the market gave, also where only the source is known', async () => {
    const avatar = `data:image/png;base64,${PNG}#avatar`
    harness = createReactHarness()
    await act(async () => harness!.render(<SkillFace skill={{ name: 'one', source: 'o/r', avatar }} />))
    await until('the icon is drawn', () => drawn() !== null)
    expect(drawn()!.getAttribute('src')).toMatch(/#avatar$|^blob:/)
    leave()
    harness = createReactHarness()
    await act(async () => harness!.render(<SkillFace skill={{ name: 'two', source: 'o/other' }} />))
    await until('the icon is drawn', () => drawn() !== null)
    expect(drawn()!.getAttribute('src')).toMatch(/#avatar$|^blob:/)
  })

  it('leaves our own download site’s icons to the page', async () => {
    const address = `data:image/png;base64,${PNG}#own`
    expect(await show(address, false)).toBe(address)
    leave()
    expect(await show(address, false)).toBe(address)
    expect(fetched).not.toHaveBeenCalled()
  })
})
