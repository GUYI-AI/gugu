import { Capacitor, registerPlugin } from '@capacitor/core'
import { applicationIconId, hasApplicationIcons } from '../../shared/application-icon'
import { rendererLogger } from '../lib/log'

const native = registerPlugin<{ apply(options: { id: string }): Promise<void> }>('GuguApplicationIcon')

type IconHost = { guguApplicationIcon?: (id: string) => Promise<void> }

export function applyAccountIcon(requested?: string): void {
  const id = applicationIconId(requested)
  const desktop = (globalThis as IconHost).guguApplicationIcon
  const change = Capacitor.isNativePlatform() ? native.apply({ id }) : desktop?.(id)
  void change?.catch((error: unknown) => {
    rendererLogger('application-icon').error({ error: String(error) }, 'Could not apply the application icon')
  })
}

// A stock-only update can retire the last alternate. On a branded installation let
// account resolution make the first choice so iOS does not switch twice at startup.
export function startPhoneApplicationIcon(): void {
  if (Capacitor.isNativePlatform() && !hasApplicationIcons) applyAccountIcon()
}
