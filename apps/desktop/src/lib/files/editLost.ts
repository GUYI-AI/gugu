import { notify } from '../notices'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'

/**
 * An edit a closed App page left to be saved was refused or never confirmed (`FileSyncPlatform.editLost`): the person is
 * told, once for however many land together, since no page is left to say it.
 */
export function notifyEditLost(): void {
  notify({ key: 'app-file-edit-lost', title: translateSessionMessage('apps.editLost'), description: translateSessionMessage('apps.editLostHint'), tier: 'error' })
}
