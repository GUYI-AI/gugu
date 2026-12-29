// The brand the app wears. Its own look is a brand like any other (DEFAULT_BRAND); an organization's is laid over it
// field by field, here and nowhere else. No React: the startup entry reads it too.
import { publicAssetPath } from "@gugu/core/shared/ui/publicAssets"
import { BRAND_KEY, BRAND_POSTER_KEY } from "../../shared/brand-storage"
import phoneArt from "@/assets/illustrations/buddy-48.svg"
import { GUGU_REPO_URL } from "./guguRepo"

/** Both #rrggbb: they are written into a stylesheet and into the share poster. */
export interface BrandColors { fill: string; ink: string }
export type BrandAccent = { light: BrandColors; dark: BrandColors }
export type Localized = Readonly<{ "zh-CN": string; "en-US": string }>
export type Themed = Readonly<{ light: string; dark: string }>

export interface Brand {
  name: Localized
  /** Set large on the share poster: one spelling in every language. */
  wordmark: string
  /** The sign-in page lines. A newline breaks the first; an empty second one is not drawn. */
  slogan: Localized
  subtitle: Localized
  /** The line under the name in About. */
  tagline: Localized
  /** The dot letters at startup. */
  word: string
  /** The app mark, and the small drawing of it for compact places. */
  icon: Themed
  iconSmall: Themed
  /** The phone sign-in picture; null shows the icon instead. */
  phoneArt: string | null
  /** The main colour for people who never chose a theme; null leaves it to the theme pack. */
  accent: BrandAccent | null
  /** The share poster: its colour, the mark before the wordmark, and the dot after it. */
  highlight: string
  posterMark: string | null
  posterDot: boolean
  /** The project that people who like the app are sent to; null asks nothing of them. */
  repo: string | null
  /** Empty pages show their words without a picture. */
  emptyBare: boolean
}

/** What an organization sets. An empty string or null keeps the app own. */
export interface OrganizationBrand {
  name: string
  /** The line on the sign-in page, under the startup wordmark and in About. */
  slogan: string
  /** The same line for English; "" shows `slogan` in every language. */
  sloganEn: string
  /** The dot letters at startup, as typed; see spell(). */
  word: string
  /** Small data URLs, so the first frame and the poster need no file. */
  logo: string | null
  logoDark: string | null
  accent: BrandAccent | null
  emptyBare: boolean
}

const ICON = publicAssetPath("/assets/app/gugu-icon-512.png")
const SMALL_ICON = publicAssetPath("/assets/app/gugu-icon-small.png")

/** The second line beside the slogan speaks of whoever the brand names. */
const offer = (name: Localized): Localized => ({
  "zh-CN": `你想做的，${name["zh-CN"]}帮你做到。`, "en-US": `What you want to do, ${name["en-US"]} helps you get done.`,
})
const NAME: Localized = { "zh-CN": "咕咕", "en-US": "Gugu" }

export const DEFAULT_BRAND: Brand = {
  name: NAME,
  wordmark: "咕咕",
  slogan: { "zh-CN": "别自己做，\n让 AI 来。", "en-US": "Don't do it yourself.\nLet AI." },
  subtitle: offer(NAME),
  tagline: { "zh-CN": "保持联系，随时随地", "en-US": "Stay connected, wherever you are" },
  word: "gugu",
  icon: { light: ICON, dark: ICON },
  iconSmall: { light: SMALL_ICON, dark: SMALL_ICON },
  phoneArt,
  accent: null,
  highlight: "#ff6040",
  posterMark: null,
  posterDot: true,
  repo: GUGU_REPO_URL,
  emptyBare: false,
}

export { BRAND_KEY, BRAND_POSTER_KEY }

const WIDE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60\u{20000}-\u{3ffff}]/u
/** Room for the dot letters: eight Chinese characters. */
export const WORD_MAX = 16
/** A wide character (Chinese, Japanese, Korean) takes the room of two. */
export const wordWidth = (word: string): number => Array.from(word).reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0)

/** What the dots spell for an organization: the typed word, else the short form of the name; "" keeps the app own. */
export function spell({ word, name }: Pick<OrganizationBrand, "word" | "name">): string {
  if (word.trim()) return word.trim()
  const first = name.trim().split(/\s+/)[0] ?? ""
  if (wordWidth(first) <= WORD_MAX) return first
  return Array.from(first).slice(0, WIDE.test(first) ? 2 : WORD_MAX).join("")
}

const everywhere = (text: string): Localized => ({ "zh-CN": text, "en-US": text })

/** The organization's slogan; one written in one language only is shown in both, and null leaves the app's own. */
function sloganOf({ slogan, sloganEn }: OrganizationBrand): Localized | null {
  const first = slogan || sloganEn
  return first ? { "zh-CN": first, "en-US": sloganEn || first } : null
}

export type OrganizationLogos = Partial<Pick<OrganizationBrand, "logo" | "logoDark">>

/** One uploaded mark serves both themes. Without either, only the app itself uses the default app icon. */
export function organizationLogo({ logo, logoDark }: OrganizationLogos): Themed | null {
  const light = logo || logoDark, dark = logoDark || logo
  return light && dark ? { light, dark } : null
}

export const organizationInitial = (name: string) => Array.from(name.trim())[0]?.toUpperCase() ?? ""

/** The whole brand an organization's choices make, stored or still a draft: what is left empty stays the app's own. */
export function dressBrand(own: OrganizationBrand | null): Brand {
  if (!own) return DEFAULT_BRAND
  const base = DEFAULT_BRAND
  const name = own.name ? everywhere(own.name) : base.name
  const mark = organizationLogo(own)
  const line = sloganOf(own)
  return {
    name,
    wordmark: own.name || base.wordmark,
    slogan: line ?? base.slogan,
    subtitle: line ? everywhere("") : offer(name),
    tagline: line ?? base.tagline,
    word: spell(own) || base.word,
    icon: mark ?? base.icon,
    iconSmall: mark ?? base.iconSmall,
    phoneArt: mark ? null : base.phoneArt,
    accent: own.accent,
    highlight: own.accent?.dark.fill ?? base.highlight,
    posterMark: mark?.dark ?? base.posterMark,
    posterDot: !own.name,
    repo: null,
    emptyBare: own.emptyBare,
  }
}

/** What the edition set on this device, for its own bookkeeping; what to draw is brand(). */
export function organizationBrand(): OrganizationBrand | null {
  // Unit tests import this without a page.
  if (typeof localStorage === "undefined") return null
  return JSON.parse(localStorage.getItem(BRAND_KEY) ?? "null") as OrganizationBrand | null
}

let current: Brand | undefined
let aside = false
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

export function brand(): Brand {
  return aside ? DEFAULT_BRAND : current ??= dressBrand(organizationBrand())
}

/** null takes the organization's look off this device. */
export function setBrand(next: OrganizationBrand | null): void {
  current = dressBrand(next)
  aside = false
  if (next) localStorage.setItem(BRAND_KEY, JSON.stringify(next))
  else {
    localStorage.removeItem(BRAND_KEY)
    localStorage.removeItem(BRAND_POSTER_KEY)
  }
  changed()
}

/**
 * The app shows its own brand while the organization's stays on this device: a personal account signing in is the app's,
 * not the organization's. The next setBrand() ends it.
 */
export function setBrandAside(next: boolean): void {
  if (aside === next) return
  aside = next
  changed()
}

export function subscribeBrand(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The drawing for the theme in use. A component takes `mark` from useBrand(), so a theme change draws it again. */
export const inTheme = (mark: Themed): string => mark[document.documentElement.dataset.theme === "dark" ? "dark" : "light"]

/** The words in the reader's language. */
export const inLanguage = (text: Localized, language: string | undefined): string => text[language?.startsWith("zh") ? "zh-CN" : "en-US"]
