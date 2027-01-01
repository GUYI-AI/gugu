import catalog from './application-icons.json'

export interface ApplicationIconCatalog {
  icons: readonly { id: string }[]
}

declare const __GUGU_APPLICATION_ICON_CATALOG__: ApplicationIconCatalog | undefined
const packagedCatalog = typeof __GUGU_APPLICATION_ICON_CATALOG__ === 'undefined' ? catalog : __GUGU_APPLICATION_ICON_CATALOG__

export const APPLICATION_ICON_CHANNEL = 'gugu:apply-application-icon'
export const hasApplicationIcons = packagedCatalog.icons.length > 0

// Only an identifier in this build can select artwork. No URLs or paths cross the native boundary.
export function applicationIconId(requested: unknown, { icons }: ApplicationIconCatalog = packagedCatalog): string {
  return typeof requested === 'string' && icons.some(icon => icon.id === requested) ? requested : 'default'
}
