import { REACTIONS } from './reactionCatalog.ts'
import artwork from './stickers/twemoji14.json' with { type: 'json' }

/** Matches Telegram Desktop's optional Twemoji style, not a Telegram-owned sticker pack. */
export const DEFAULT_STICKER_CREDIT = {
  label: 'Twemoji © Twitter, Inc. and other contributors',
  url: 'https://github.com/twitter/twemoji/tree/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
} as const

export interface DefaultSticker {
  readonly id: string
  readonly emoji: string
  readonly en: string
  readonly zh: string
  /** Bundled PNG; opening the picker never requests an image from a third party. */
  readonly src: string
}

export const DEFAULT_STICKERS: readonly DefaultSticker[] = artwork.map(({ id, emoji, base64 }) => {
  // Emoji labels/semantics are the same ones rendered for agent & human text reactions.
  const labels = REACTIONS.find(entry => entry.emoji === emoji)
  if (!labels) throw new Error(`No reaction label for default sticker: ${id}`)
  return { id, emoji, en: labels.en, zh: labels.zh, src: `data:image/png;base64,${base64}` }
})

/** Only a catalog id is accepted. Never fetch a caller-supplied URL or stage/send on their behalf. */
export async function defaultStickerFile(id: string): Promise<File> {
  const sticker = artwork.find(entry => entry.id === id)
  if (!sticker) throw new Error('Unknown default sticker')
  const bytes = Uint8Array.from(atob(sticker.base64), char => char.charCodeAt(0))
  return new File([bytes], `twemoji-${sticker.id}.png`, { type: 'image/png' })
}
