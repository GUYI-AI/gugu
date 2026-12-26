import type { ReactNode } from 'react'
import { RailAppIcon } from '@/components/RailAppIcon'
import { followLink } from '@/lib/guguLinks'
import { PHONE_HOST, useInstalledApps } from '@renderer/features/apps/installed-apps'

export type PhoneHomeApp = { id: string; name: string; icon: ReactNode; open: () => void }

/**
 * The Apps with a page of their own on this phone, for a home page to list; each opens over the whole screen. null while
 * the phone's list is not read.
 */
export function usePhoneHomeApps(): PhoneHomeApp[] | null {
  const installed = useInstalledApps(PHONE_HOST)
  if (installed.state !== 'value') return null
  return installed.value.appsIn('page').map((app) => ({
    id: app.extensionId,
    name: app.name,
    icon: <RailAppIcon app={app} />,
    open: () => { void followLink({ kind: 'app', extensionId: app.extensionId, tab: app.kind.slice(app.extensionId.length + 1), path: '', query: {}, place: null }) },
  }))
}
