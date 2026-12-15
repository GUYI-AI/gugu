import { i18n } from '@/i18n'
import { onStorageUnreachable } from './indexedDbHandle'
import { notify } from './notices'

export const STORAGE_UNREACHABLE_NOTICE = 'storage-unreachable'

/**
 * The page's databases cannot be opened again until it reloads (indexedDbHandle). The person reloads, after saving what
 * they have not sent: the page never reloads under them.
 */
export function installStorageUnreachableNotice(reload: () => void = () => window.location.reload()): () => void {
  return onStorageUnreachable(() => notify({
    key: STORAGE_UNREACHABLE_NOTICE,
    tier: 'error',
    ongoing: true,
    title: () => i18n.t('storageUnreachable.title', { ns: 'main' }),
    action: { label: () => i18n.t('storageUnreachable.reload', { ns: 'main' }), onClick: reload },
  }))
}
