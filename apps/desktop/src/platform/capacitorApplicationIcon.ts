import { Capacitor, registerPlugin } from '@capacitor/core'
import { currentApplicationIcon } from '../../shared/application-icon'
import { rendererLogger } from '../lib/log'

const native = registerPlugin<{ apply(options: { id: string }): Promise<void> }>('GuguApplicationIcon')

export function startPhoneApplicationIcon(): void {
  if (!Capacitor.isNativePlatform()) return
  void native.apply({ id: currentApplicationIcon() }).catch((error: unknown) => {
    rendererLogger('mobile/application-icon').error({ error: String(error) }, 'Could not apply the server application icon')
  })
}
