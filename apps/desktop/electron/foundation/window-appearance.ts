import { isSupportedLocale, type SupportedLocale } from '../../shared/locale'

/**
 * @@@window-appearance - What the desktop window is drawn in: its language, and whether it is dark. Only the window can
 * know (the person's preferences are its file, the system's appearance needs a screen), so it tells each account's
 * process: in the process's first line, then on every change (account-processes.ts → desktop-account-control.ts). That
 * process takes it as told, ❌ works it out from its environment. Null in every other process: the window itself, and a
 * Gugu server, which has no window.
 */
export type WindowAppearance = { locale: SupportedLocale; dark: boolean }

let told: WindowAppearance | null = null
const listeners = new Set<() => void>()

export const windowAppearance = (): WindowAppearance | null => told

export function takeWindowAppearance(value: unknown): void {
  const { locale, dark } = (value ?? {}) as Record<string, unknown>
  if (!isSupportedLocale(locale) || typeof dark !== 'boolean') throw new Error('desktop-account: the window did not say what it is drawn in')
  told = { locale, dark }
  for (const listener of listeners) listener()
}

export function onWindowAppearance(listener: () => void): void {
  listeners.add(listener)
}
