import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { hostCatalog } from '../../../shared/host-localization'
import { MoreHorizontal } from '@/lib/icons'
import { FALLBACK_LOCALE, matchSupportedLocale } from '../../../shared/locale'
import type { ContentMenuEntry } from '@/session/shared/content-context-menu'
import { FILE_VIEWER_ATTRIBUTE, FILE_VIEWER_MENU_EVENT, fileViewerMenuItems, type FileViewerMenuRequest } from '@/session/shared/preview/file-viewer-menu'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'

/** ⋯ acts on the whole file. A press in the document belongs to the system, even before a selection exists. */
export function MobileFileContextMenu({ label, className }: { label: string; className?: string }) {
  const { i18n } = useTranslation()
  const [items, setItems] = useState<ContentMenuEntry[]>([])
  return <DropdownMenu.Root onOpenChange={(open, details) => {
    if (!open) return
    const root = details.trigger?.closest(`[${FILE_VIEWER_ATTRIBUTE}]`)
    const id = root?.getAttribute(FILE_VIEWER_ATTRIBUTE)
    if (!root || !id) return details.cancel()
    const context: FileViewerMenuRequest = { action: 'snapshot', requestId: crypto.randomUUID(), selection: { text: '' } }
    root.dispatchEvent(new CustomEvent(FILE_VIEWER_MENU_EVENT, { detail: context }))
    const labels = hostCatalog(matchSupportedLocale(i18n.resolvedLanguage) ?? FALLBACK_LOCALE).fileViewerMenu
    setItems(fileViewerMenuItems(context, labels, action => {
      // A different file may have replaced this viewer while the menu was open.
      if (root.isConnected && root.getAttribute(FILE_VIEWER_ATTRIBUTE) === id) {
        root.dispatchEvent(new CustomEvent(FILE_VIEWER_MENU_EVENT, { detail: { ...context, action } }))
      }
    }))
  }}>
    <DropdownMenu.Trigger render={<IconButton size="lg" aria-label={label} className={className}><MoreHorizontal /></IconButton>} />
    <DropdownMenu.Content align="end">
      {items.map(item => item.type !== 'separator' && <MenuItem key={item.id} onClick={item.click}>{item.label}</MenuItem>)}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
}
