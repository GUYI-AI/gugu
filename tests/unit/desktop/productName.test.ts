// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { i18n, registerLocaleNamespace } from '@/i18n'
import { setBrand, setBrandAside, type OrganizationBrand } from '@/lib/brand'
import { registerSessionLocaleResources, translateSessionMessage } from '@/session/renderer/localization/locale-store'

const tables = import.meta.glob('../../../apps/desktop/src/i18n/locales/*/*.ts', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const own: OrganizationBrand = { name: '青澜 $& Gugu', slogan: '', sloganEn: '', word: '', logo: null, logoDark: null, accent: null, emptyBare: false }

registerLocaleNamespace('productName', {
  'zh-CN': { open: '打开{{brand}}', by: '{{who}} 用{{brand}}', kept: '咕咕积分' },
  'en-US': { open: 'Open {{brand}}', by: '{{who}} uses {{brand}}', kept: 'Gugu credits' },
})
registerSessionLocaleResources()
i18n.addResource('zh-CN', 'session', 'test.named', '{brand}在处理')
i18n.addResource('en-US', 'session', 'test.named', '{brand} is working')

const said = () => [i18n.t('open', { ns: 'productName' }), i18n.t('by', { ns: 'productName', who: 'Gugu' }), i18n.t('kept', { ns: 'productName' }), translateSessionMessage('test.named')]

afterEach(async () => { setBrand(null); await i18n.changeLanguage('zh-CN') })

describe('the product name in a sentence', () => {
  it('is the app own, in the language in use', async () => {
    expect(said()).toEqual(['打开咕咕', 'Gugu 用咕咕', '咕咕积分', '咕咕在处理'])
    await i18n.changeLanguage('en-US')
    expect(said()).toEqual(['Open Gugu', 'Gugu uses Gugu', 'Gugu credits', 'Gugu is working'])
  })

  it('keeps the original spelling of each English label without changing custom names', async () => {
    await i18n.changeLanguage('en-US')
    const labels = () => [
      translateSessionMessage('sessionHistory.filterDefault'),
      translateSessionMessage('apps.needsNewerApp', { version: '1.2' }),
      translateSessionMessage('test.named'),
    ]
    const originals = ['gugu agents', 'Needs gugu 1.2 or newer', 'Gugu is working']
    expect(labels()).toEqual(originals)
    setBrand({ ...own, name: 'NorthStar' })
    expect(labels()).toEqual(['NorthStar agents', 'Needs NorthStar 1.2 or newer', 'NorthStar is working'])
    setBrand({ ...own, name: '' })
    expect(labels()).toEqual(originals)
    setBrand(null)
    expect(labels()).toEqual(originals)
  })

  it('keeps a name that looks like a translation call literal in both languages', async () => {
    const name = 'North $t(productName:kept)'
    setBrand({ ...own, name })
    expect(said()[0]).toBe('打开' + name)
    await i18n.changeLanguage('en-US')
    expect(said()[0]).toBe('Open ' + name)
    expect(said()[2]).toBe('Gugu credits')
  })

  it('is the organization one while its brand is on, in messages already resolved too, and never touches what people wrote', async () => {
    said()
    setBrand(own)
    expect(said()).toEqual(['打开青澜 $& Gugu', 'Gugu 用青澜 $& Gugu', '咕咕积分', '青澜 $& Gugu在处理'])
    setBrandAside(true)
    expect(said()[3]).toBe('咕咕在处理')
    setBrand(own)
    await i18n.changeLanguage('en-US')
    expect(said()).toEqual(['Open 青澜 $& Gugu', 'Gugu uses 青澜 $& Gugu', 'Gugu credits', '青澜 $& Gugu is working'])
    setBrand(null)
    expect(said()[3]).toBe('Gugu is working')
  })

  it('is written {{brand}} in these tables: {brand} is filled in for session messages only', () => {
    expect(Object.keys(tables).length).toBeGreaterThan(20)
    expect(Object.entries(tables).filter(([, text]) => /(?<!\{)\{brand\}/.test(text)).map(([file]) => file)).toEqual([])
  })
})
