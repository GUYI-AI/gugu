import { describe, expect, it } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { withBoughtComputerName } from './cloudComputerDevice'

const row = (label: string, bought: boolean) => ({ device_id: label, label, ...(bought ? { cloud_computer_bought: true } : {}) }) as Device

describe('withBoughtComputerName', () => {
  it('says the delivered name in the interface language', () => {
    expect(withBoughtComputerName([row('云电脑', true)], 'Cloud computer')[0]!.label).toBe('Cloud computer')
  })
  it('keeps a renamed computer, any other device, and the list itself when nothing changes', () => {
    const rows = [row('build box', true), row('云电脑', false)]
    expect(withBoughtComputerName(rows, 'Cloud computer')).toBe(rows)
    const chinese = [row('云电脑', true)]
    expect(withBoughtComputerName(chinese, '云电脑')).toBe(chinese)
  })
})
