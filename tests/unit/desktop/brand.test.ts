// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND_KEY, BRAND_POSTER_KEY, DEFAULT_BRAND, brand, dressBrand, inLanguage, inTheme, organizationBrand, setBrand, spell, subscribeBrand, type OrganizationBrand } from '../../../apps/desktop/src/lib/brand'

const own: OrganizationBrand = { name: '青澜工作台', slogan: '', word: '', logo: 'data:light', logoDark: null, accent: null, emptyBare: false }

afterEach(() => { setBrand(null); delete document.documentElement.dataset.theme })

describe('organization brand', () => {
  it('stores what the edition set, and clearing removes the first-frame picture too', () => {
    const seen = vi.fn(), stop = subscribeBrand(seen)
    localStorage.setItem(BRAND_POSTER_KEY, 'data:poster')
    setBrand(own)
    expect(JSON.parse(localStorage.getItem(BRAND_KEY)!)).toEqual(own)
    expect(organizationBrand()).toEqual(own)
    setBrand(null)
    expect(brand()).toBe(DEFAULT_BRAND)
    expect(organizationBrand()).toBeNull()
    expect(localStorage.getItem(BRAND_KEY)).toBeNull()
    expect(localStorage.getItem(BRAND_POSTER_KEY)).toBeNull()
    expect(seen).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps the app own colours when a colour is not #rrggbb', () => {
    const good = { fill: '#0f766e', ink: '#ffffff' }
    setBrand({ ...own, accent: { light: good, dark: good } })
    expect(brand().accent).toEqual({ light: good, dark: good })
    for (const fill of ['#fff', 'teal', 'rgb(0, 0, 0)', '#0f766e; } body { display: none']) {
      setBrand({ ...own, accent: { light: good, dark: { fill, ink: '#ffffff' } } })
      expect(brand().accent, fill).toBeNull()
      expect(JSON.parse(localStorage.getItem(BRAND_KEY)!).accent, fill).toBeNull()
    }
  })

  it('lays what was set over the app own brand, field by field', () => {
    setBrand({ ...own, logo: null })
    expect(brand()).toEqual({ ...DEFAULT_BRAND, name: { 'zh-CN': '青澜工作台', 'en-US': '青澜工作台' }, wordmark: '青澜工作台', word: '青澜',
      posterDot: false, repo: null,
      subtitle: { 'zh-CN': '你想做的，青澜工作台帮你做到。', 'en-US': 'What you want to do, 青澜工作台 helps you get done.' } })
    setBrand({ ...own, name: '', slogan: '一起交付' })
    expect(inLanguage(brand().name, 'zh-CN')).toBe('咕咕')
    expect(inLanguage(brand().name, 'en-US')).toBe('Gugu')
    expect(inLanguage(brand().slogan, 'en-US')).toBe('一起交付')
    expect(inLanguage(brand().subtitle, 'en-US')).toBe('')
  })

  it('takes the other theme mark when only one was uploaded', () => {
    document.documentElement.dataset.theme = 'dark'
    setBrand(own)
    expect(inTheme(brand().icon)).toBe('data:light')
    expect(brand().phoneArt).toBeNull()
    setBrand({ ...own, logoDark: 'data:dark' })
    expect(inTheme(brand().icon)).toBe('data:dark')
    expect(brand().posterMark).toBe('data:dark')
  })

  it.each([
    [{ word: ' ACME ', name: 'x' }, 'ACME'],
    [{ word: '', name: '' }, ''],
    [{ word: '', name: '青澜工作台' }, '青澜'],
    [{ word: '', name: '青澜科技' }, '青澜科技'],
    [{ word: '', name: 'Northwind Traders' }, 'Northwin'],
  ])('spells %o as %s', (input, word) => {
    expect(spell(input)).toBe(word)
  })

  it('speaks of the organization in the second line, and dresses a draft without storing it', () => {
    const draft = dressBrand({ ...own, name: 'Acme', slogan: '' })
    expect(inLanguage(draft.subtitle, 'zh-CN')).toBe('你想做的，Acme帮你做到。')
    expect(inLanguage(draft.subtitle, 'en-US')).toBe('What you want to do, Acme helps you get done.')
    expect(organizationBrand()).toBeNull()
    expect(brand()).toBe(DEFAULT_BRAND)
    expect(inLanguage(DEFAULT_BRAND.subtitle, 'zh-CN')).toBe('你想做的，咕咕帮你做到。')
  })

  it.each([
    ['a null slogan', { name: 'Acme', slogan: null, word: '' }, 'Acme'],
    ['no word', { name: 'Acme' }, 'Acme'],
    ['nothing in it', {}, 'gugu'],
  ])('starts with a stored brand that has %s', async (_case, saved, word) => {
    localStorage.setItem(BRAND_KEY, JSON.stringify(saved))
    vi.resetModules()
    const fresh = await import('../../../apps/desktop/src/lib/brand')
    expect(fresh.brand().word).toBe(word)
    expect(fresh.brand().slogan).toBe(fresh.DEFAULT_BRAND.slogan)
  })

  it('keeps the app own look for broken JSON', async () => {
    localStorage.setItem(BRAND_KEY, '{bad')
    vi.resetModules()
    const fresh = await import('../../../apps/desktop/src/lib/brand')
    expect(fresh.brand()).toEqual(fresh.DEFAULT_BRAND)
  })
})
