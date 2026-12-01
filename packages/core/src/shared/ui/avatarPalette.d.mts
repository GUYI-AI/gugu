/** The twelve identity hues shared by every default avatar. No generated color is persisted. */
export interface BodyColor {
  zh: string
  en: string
  /** OKLCH 色相(度) */
  hue: number
}
export type Rgb = readonly [number, number, number]
export type AvatarTheme = 'light' | 'dark'
export declare const BODY_LIGHTNESS: number
export declare const BODY_CHROMA: number
export declare const BODY_COLORS: readonly BodyColor[]
export declare function hash32(s: string): number
export declare function oklchToLinearSrgb(L: number, C: number, hueDeg: number): Rgb
export declare function avatarColorIndex(id: string): number
export declare const AVATAR_FEATURE_COLOR: '#131518'
export interface AvatarShades { body: string; background: string; human: string; groupStroke: string; groupText: string }
/** Approved light/dark shades of the same hue; stored as 8-bit sRGB for identical SVG/CSS contrast. */
export declare const AVATAR_PALETTE: readonly { light: AvatarShades; dark: AvatarShades }[]
