// What an organization put in place of the app own look. No React here: the startup entry reads it too.
// The edition layer writes it with setBrand(); the first frame reads the stored copy before any module runs.

/** Both #rrggbb: they are written into a stylesheet, and the share poster adds two alpha digits to the fill. */
export interface BrandColors { fill: string; ink: string }

/** An empty string or null keeps the app own. */
export interface Brand {
  name: string
  /** The line on the sign-in page and under the startup wordmark. */
  slogan: string
  /** The dot letters at startup, as typed; see brandWord(). */
  word: string
  /** Small data URLs, so the first frame and the poster need no file. */
  logo: string | null
  logoDark: string | null
  accent: { light: BrandColors; dark: BrandColors } | null
  /** Empty pages show their words without a picture. */
  emptyBare: boolean
}

export const BRAND_KEY = "gugu.brand"
/** A still first frame of the startup picture (data URL), written by the edition layer. */
export const BRAND_POSTER_KEY = "gugu.brand.poster"

const HEX = /^#[0-9a-f]{6}$/i
const text = (value: unknown): string => typeof value === "string" ? value : ""
const picture = (value: unknown): string | null => typeof value === "string" && value ? value : null
function colors(value: unknown): BrandColors | null {
  const { fill, ink } = (value ?? {}) as Partial<BrandColors>
  return HEX.test(text(fill)) && HEX.test(text(ink)) ? { fill: fill!, ink: ink! } : null
}

// A stored copy or a caller can miss fields or hold the wrong type. The first frame reads this before anything can
// repair it, so every field gets a usable value here: ❌ cast what was parsed to Brand.
function readBrand(value: unknown): Brand | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const given = value as Partial<Record<keyof Brand, unknown>>
  const pair = (given.accent ?? {}) as { light?: unknown; dark?: unknown }
  const light = colors(pair.light), dark = colors(pair.dark)
  return {
    name: text(given.name), slogan: text(given.slogan), word: text(given.word),
    logo: picture(given.logo), logoDark: picture(given.logoDark),
    // Any other spelling of a colour keeps the app own, instead of breaking what builds on the six digits.
    accent: light && dark ? { light, dark } : null,
    emptyBare: given.emptyBare === true,
  }
}

function stored(): Brand | null {
  if (typeof localStorage === "undefined") return null
  try { return readBrand(JSON.parse(localStorage.getItem(BRAND_KEY) ?? "null")) }
  catch { return null }
}

let current: Brand | null | undefined
const listeners = new Set<() => void>()

/** null = the app own look. */
export function brand(): Brand | null {
  if (current === undefined) current = stored()
  return current
}

export function setBrand(given: Brand | null): void {
  const next = readBrand(given)
  current = next
  if (next) localStorage.setItem(BRAND_KEY, JSON.stringify(next))
  else {
    localStorage.removeItem(BRAND_KEY)
    localStorage.removeItem(BRAND_POSTER_KEY)
  }
  for (const listener of listeners) listener()
}

export function subscribeBrand(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The mark for the theme in use; null keeps the app own. */
export function brandLogo(own: Brand | null = brand()): string | null {
  if (!own) return null
  const dark = document.documentElement.dataset.theme === "dark"
  return dark ? own.logoDark ?? own.logo : own.logo ?? own.logoDark
}

const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60\u{20000}-\u{3ffff}]/u
export const WORD_MAX = 8
/** A wide character (Chinese, Japanese, Korean) takes the room of two. */
export const wordWidth = (word: string): number => Array.from(word).reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0)

/** What the dots spell: the typed word, else the short form of the name; null = the app own letters. */
export function brandWord(own: Pick<Brand, "word" | "name"> | null = brand()): string | null {
  if (!own) return null
  if (own.word.trim()) return own.word.trim()
  const first = own.name.trim().split(/\s+/)[0] ?? ""
  if (!first) return null
  if (wordWidth(first) <= WORD_MAX) return first
  return Array.from(first).slice(0, WIDE.test(first) ? 2 : WORD_MAX).join("")
}
