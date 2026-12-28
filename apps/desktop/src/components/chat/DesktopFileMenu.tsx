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
import { hostCatalog } from '../../../shared/host-localization'
import { FALLBACK_LOCALE, matchSupportedLocale } from '../../../shared/locale'
import { REVEAL_LABEL_KEY } from '@renderer/lib/local-file-actions'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { MenuItem, MenuSeparator, MenuSubmenu } from '../ui/Menu'

const fileMenu = replica({
  name: 'desktopChatFileActions',
  scope: 'account',
  networkMode: 'always',
  read: async (_account: string, source: AttachmentSource, part: 'menu' | 'programs'): Promise<FileOption[]> =>
    desktopFileOptions(source)?.(part === 'menu' ? 'menu' : undefined) ?? [],
  keep: 0,
  fresh: 0,
})

// The portal mounts these rows only when Open With is expanded.
function Programs({ source, run }: { source: AttachmentSource; run: (pick: FilePick) => void }) {
  const { t } = useTranslation('messaging')
  const reading = useReplica(fileMenu, [source, 'programs'])
  if (reading.state === 'unknown') return <MenuItem disabled>{t('common.loading')}</MenuItem>
  if (reading.state === 'error' || reading.error || !reading.value.length) return <MenuItem disabled>{t('linkPill.fileUnavailable')}</MenuItem>
  const programs = reading.value.find(row => 'choices' in row)
  if (!programs) return <MenuItem disabled>{t('header.noApps')}</MenuItem>
  return <>{programs.choices.map(({ label, pick }, index) =>
    <MenuItem key={index} onClick={() => run(pick)}>{label}</MenuItem>)}</>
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
  const { i18n } = useTranslation('messaging')
  const { toast } = useToast()
  const reading = useReplica(fileMenu, [source, 'menu'])
  const request = desktopFileOptions(source)
  if (!request) return children?.(items) ?? null
  const labels = hostCatalog(matchSupportedLocale(i18n.resolvedLanguage) ?? FALLBACK_LOCALE).fileActions
  const rows = reading.state === 'value' && !reading.error ? reading.value : []
  const choice = (action: FilePick['action']) => rows.find(row => 'pick' in row && row.pick.action === action)
  const run = (pick: FilePick) => {
    close?.()
    void request(pick).catch((error: unknown) => toast(messageForUser(error), 'error'))
  }
  const command = (action: FilePick['action'], label: string, icon: ReactNode) => {
    const row = choice(action)
    const pick = row && 'pick' in row ? row.pick : null
    return <MenuItem data-testid={'file-' + action} icon={icon} disabled={!pick}
      onClick={pick ? () => run(pick) : undefined}>{row?.label ?? label}</MenuItem>
  }
  // A pending file check can enable a command, but it cannot move Reply or replace it under the pointer.
  const original = items.find(item => item.key === 'download')
  const saveAs = choice('saveAs')
  return <>
    {command('reveal', translateSessionMessage(REVEAL_LABEL_KEY), <FolderOpen size={15} />)}
    <MenuSubmenu label={labels.open} icon={<AppWindow size={15} />} data-testid="file-open-with">
      <Programs source={source} run={run} />
    </MenuSubmenu>
    {command('copy', labels.path, <Copy size={15} />)}
    {saveAs ? command('saveAs', labels.saveAs, <Download size={15} />)
      : original && !choice('download') ? <MenuItem data-testid="file-download" icon={<Download size={15} />}
          disabled={original.disabled} onClick={original.onSelect}>{original.label}</MenuItem>
      : command('download', labels.download, <Download size={15} />)}
    {children && <MenuSeparator />}
    {children?.(items.filter(item => item.key !== 'download'))}
  </>
}
