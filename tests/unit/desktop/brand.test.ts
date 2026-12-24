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
})
