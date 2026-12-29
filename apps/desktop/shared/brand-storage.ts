// @@@brand-storage - where the brand a device wears is kept. The page writes it, and so do the two hosts that carry a
// server's brand across the switch to it: the desktop preload and the phone's connect.
export const BRAND_KEY = 'gugu.brand'
/** A still first frame of the startup picture (data URL), written by the edition layer. */
export const BRAND_POSTER_KEY = 'gugu.brand.poster'

/** What a device wears: a brand as it is stored (`OrganizationBrand`, plus what its writer keeps with it). */
export interface StoredLook { brand: object; poster: string | null }

export function forgetLook(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(BRAND_KEY)
  storage.removeItem(BRAND_POSTER_KEY)
}

export function storeLook(storage: Pick<Storage, 'setItem' | 'removeItem'>, { brand, poster }: StoredLook): void {
  storage.setItem(BRAND_KEY, JSON.stringify(brand))
  storage.removeItem(BRAND_POSTER_KEY)
  // The picture can be refused for room. The words and marks above are already in, and the startup screen then shows
  // them without it.
  if (poster) try { storage.setItem(BRAND_POSTER_KEY, poster) } catch { /* no room */ }
}
