import { wordWidth } from './brand'
import motionDocument from './startup-motion.html?raw'

/** The dot letters' document: what the startup screen runs, and what a preview of it shows. */
export function startupWordDocument(word: string, foregroundRgb: string, options: { background?: string; phase?: 'assemble' | 'settled'; hold?: boolean; attemptId?: string } = {}): string {
  return motionDocument
    .replaceAll('__MOTION_RGB__', foregroundRgb)
    .replaceAll('__MOTION_BG__', options.background ?? 'transparent')
    .replaceAll('__STARTUP_PHASE__', options.phase ?? 'assemble')
    .replaceAll('__STARTUP_HOLD__', options.hold ? 'true' : 'false')
    .replaceAll('__STARTUP_ATTEMPT__', options.attemptId ?? '')
    // Typed by a team admin and placed inside a script: as a JSON string, with no way to close the tag.
    .replace('__STARTUP_WORD__', () => JSON.stringify(word).replaceAll('<', '\\u003c'))
    .replace('__STARTUP_WIDE__', String(wordWidth(word) > Array.from(word).length))
}
