// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND_KEY, BRAND_POSTER_KEY, brand, brandLogo, brandWord, setBrand, subscribeBrand, type Brand } from '../../../apps/desktop/src/lib/brand'

const own: Brand = { name: '青澜工作台', slogan: '', word: '', logo: 'data:light', logoDark: null, accent: null, emptyBare: false }

afterEach(() => { setBrand(null); delete document.documentElement.dataset.theme })

describe('organization brand', () => {
  it('stores what the edition set, and clearing removes the first-frame picture too', () => {
    const seen = vi.fn(), stop = subscribeBrand(seen)
    localStorage.setItem(BRAND_POSTER_KEY, 'data:poster')
    setBrand(own)
    expect(JSON.parse(localStorage.getItem(BRAND_KEY)!)).toEqual(own)
    setBrand(null)
    expect(brand()).toBeNull()
    expect(localStorage.getItem(BRAND_KEY)).toBeNull()
    expect(localStorage.getItem(BRAND_POSTER_KEY)).toBeNull()
    expect(seen).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps the app own colours when a colour is not #rrggbb', () => {
    const good = { fill: '#0f766e', ink: '#ffffff' }
    setBrand({ ...own, accent: { light: good, dark: good } })
    expect(brand()!.accent).toEqual({ light: good, dark: good })
    for (const fill of ['#fff', 'teal', 'rgb(0, 0, 0)', '#0f766e; } body { display: none']) {
      setBrand({ ...own, accent: { light: good, dark: { fill, ink: '#ffffff' } } })
      expect(brand()!.accent, fill).toBeNull()
      expect(JSON.parse(localStorage.getItem(BRAND_KEY)!).accent, fill).toBeNull()
    }
  })

  it('takes the other theme mark when only one was uploaded', () => {
    document.documentElement.dataset.theme = 'dark'
    expect(brandLogo(own)).toBe('data:light')
    expect(brandLogo({ ...own, logoDark: 'data:dark' })).toBe('data:dark')
    expect(brandLogo(null)).toBeNull()
  })

  it.each([
    [{ word: ' ACME ', name: 'x' }, 'ACME'],
    [{ word: '', name: '' }, null],
    [{ word: '', name: '青澜工作台' }, '青澜'],
    [{ word: '', name: '青澜科技' }, '青澜科技'],
    [{ word: '', name: 'Northwind Traders' }, 'Northwin'],
  ])('spells %o as %s', (input, word) => {
    expect(brandWord(input)).toBe(word)
  })

  it.each([
    ['a null slogan', { name: 'Acme', slogan: null, word: '' }],
    ['no word', { name: 'Acme' }],
    ['nothing in it', {}],
    ['numbers and half a colour pair', { name: 7, word: 7, logo: 3, accent: { light: null } }],
  ])('reads a stored brand with %s into usable fields', async (_case, saved) => {
    localStorage.setItem(BRAND_KEY, JSON.stringify(saved))
    vi.resetModules()
    const fresh = await import('../../../apps/desktop/src/lib/brand')
    const read = fresh.brand()!
    expect([read.slogan, read.word]).toEqual(['', ''])
    expect([read.logo, read.accent, read.emptyBare]).toEqual([null, null, false])
    expect(fresh.brandWord()).toBe(read.name || null)
  })

  it.each([['a string', '"Acme"'], ['a list', '[]'], ['broken JSON', '{bad']])('keeps the app own look for %s', async (_case, saved) => {
    localStorage.setItem(BRAND_KEY, saved)
    vi.resetModules()
    expect((await import('../../../apps/desktop/src/lib/brand')).brand()).toBeNull()
  })
})
