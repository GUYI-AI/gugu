import { createInstance } from 'i18next'
import { expect, it } from 'vitest'
import { duration } from '@/components/usage/format'
import en from '@/i18n/locales/en-US/settings'
import zh from '@/i18n/locales/zh-CN/settings'

it('distinguishes short active time from zero without changing longer usage labels', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'en-US',
    resources: { 'en-US': { settings: en }, 'zh-CN': { settings: zh } },
    interpolation: { escapeValue: false },
  })
  for (const [lang, minute, hour] of [['en-US', 'min', 'h'], ['zh-CN', '分钟', '小时']] as const) {
    const t = i18n.getFixedT(lang, 'settings')
    expect(duration(0, t)).toBe(`0 ${minute}`)
    expect(duration(1, t)).toBe(`<1 ${minute}`)
    expect(duration(29, t)).toBe(`<1 ${minute}`)
    expect(duration(30, t)).toBe(`1 ${minute}`)
    expect(duration(90, t)).toBe(`2 ${minute}`)
    expect(duration(3600, t)).toBe(`1 ${hour}`)
  }
})
