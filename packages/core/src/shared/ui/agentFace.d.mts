import type { AvatarTheme } from './avatarPalette.mjs'
/** All built-in v1 looks, including older URLs without expression parameters. Custom images stay custom. */
export declare function isLookAvatarUrl(avatar: string | null | undefined): boolean
/** An ordinary agent's default face (no uploaded picture): one SVG on every host, seeded by the stable id. */
export declare function agentBeamSvg(id: string, theme: AvatarTheme): string
