import type { ReactNode } from 'react'
import { replica, useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { fileRefKey } from '@gugu/core/shared/fileResolver'
import type { FileOption, FilePick } from '../../../shared/chat-file-actions'
import { AppWindow, Copy, Download, FolderOpen } from '@/lib/icons'
import { desktopFileOptions } from '@/lib/fileAccess'
import { messageForUser } from '@/lib/userFacingError'
import { useToast } from '../toastContext'
import type { MessageActionItem } from './messageActionItems'
import { Unknown } from '../ui/Unknown'
import { MenuItem, MenuSeparator, MenuSubmenu } from '../ui/Menu'

const fileMenu = replica({
  name: 'desktopChatFileActions',
  scope: 'account',
  networkMode: 'always',
  read: async (_account: string, source: AttachmentSource): Promise<FileOption[]> => desktopFileOptions(source)?.() ?? [],
  keep: 0,
  fresh: 0,
})

const icons = { download: Download, saveAs: Download, copy: Copy, reveal: FolderOpen }
function fileIcon(pick: FilePick) {
  const Icon = pick.action === 'open' ? AppWindow : icons[pick.action]
  return <Icon size={15} />
}

type MenuOptions = {
  close?: () => void
  items?: MessageActionItem[]
  children?: (items: MessageActionItem[]) => ReactNode
}

/** Lives inside an open menu. The preview and the message use the same actions, including file links. */
export function DesktopFileMenu({ source, ...props }: MenuOptions & { source?: AttachmentSource }) {
  const ref = source && attachmentFileRef(source)
  if (!source || !ref || !globalThis.window?.electronAPI) return props.children?.(props.items ?? []) ?? null
  const as = source.kind === 'message' ? source.as : undefined
  return <FileRows key={JSON.stringify([fileRefKey(ref), as])} source={source} {...props} />
}

function FileRows({ source, close, items = [], children }: MenuOptions & { source: AttachmentSource }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const reading = useReplica(fileMenu, [source])
  const request = desktopFileOptions(source)
  if (!request) return children?.(items) ?? null
  // Publish the menu in one pass. Inserting file rows above a live Reply can change the target under the pointer.
  if (reading.state === 'unknown') return <>
    <MenuItem disabled><Unknown className="w-32" /></MenuItem>
    <MenuItem disabled><Unknown /></MenuItem>
  </>
  const unavailable = <MenuItem disabled>{t('linkPill.fileUnavailable')}</MenuItem>
  if (reading.state === 'error' || reading.error || !reading.value.length) return children?.(items) ?? unavailable
  // Only an actual Download or Reveal replaces the surface's download.
  const primary = reading.value.some(row => 'pick' in row && (row.pick.action === 'download' || row.pick.action === 'reveal'))
  const run = (pick: FilePick) => {
    close?.()
    void request(pick).catch((error: unknown) => toast(messageForUser(error), 'error'))
  }
  return <>
    {reading.value.map(row => 'choices' in row
      ? <MenuSubmenu key="open" label={row.label} icon={<AppWindow size={15} />} data-testid="file-open-with">
          {row.choices.map(({ label, pick }, index) => <MenuItem key={index} onClick={() => run(pick)}>{label}</MenuItem>)}
        </MenuSubmenu>
      : <MenuItem key={row.pick.action} data-testid={'file-' + row.pick.action}
          icon={fileIcon(row.pick)}
          onClick={() => run(row.pick)}>{row.label}</MenuItem>)}
    {children && <MenuSeparator />}
    {children?.(primary ? items.filter(item => item.key !== 'download') : items)}
  </>
}
