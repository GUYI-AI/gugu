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
  read: async (_account: string, source: AttachmentSource): Promise<FileOption[]> =>
    desktopFileOptions(source)?.('menu') ?? [],
  keep: 60_000,
  fresh: 0,
})

// Keep a warm submenu for the same account, file and revision. Every pick still
// rechecks access, the revision and the system's current list on the host.
const filePrograms = replica({
  name: 'desktopChatFilePrograms',
  scope: 'account',
  networkMode: 'always',
  read: async (_account: string, source: AttachmentSource, sha: string): Promise<FileOption[]> => {
    const rows = await desktopFileOptions(source)?.()
    return rows?.filter(row => 'choices' in row && row.choices.every(choice => choice.pick.sha === sha)) ?? []
  },
  fresh: 30_000,
  keep: 60_000,
})

function Programs({ source, sha, run }: { source: AttachmentSource; sha?: string; run: (pick: FilePick) => void }) {
  const { t } = useTranslation('messaging')
  const reading = useReplica(filePrograms, sha ? [source, sha] : null)
  if (reading.state === 'unknown') return <MenuItem disabled>{t('common.loading')}</MenuItem>
  if (reading.state === 'error' || reading.error) return <MenuItem disabled>{t('linkPill.fileUnavailable')}</MenuItem>
  const programs = reading.value.find(row => 'choices' in row)
  if (!programs) return <MenuItem disabled>{t('header.noApps')}</MenuItem>
  return <>{programs.choices.map(({ icon, label, pick }) =>
    <MenuItem key={pick.action === 'open' ? pick.handler : label}
      icon={icon ? <img src={icon} width={18} height={18} alt="" draggable={false} /> : <AppWindow size={15} />}
      onClick={() => run(pick)}>{label}</MenuItem>)}</>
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
  const reading = useReplica(fileMenu, [source])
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
  const file = rows.find(row => 'pick' in row)
  const sha = file && 'pick' in file ? file.pick.sha : undefined
  const other = items.filter(item => item.key !== 'download' && item.key !== 'showInFolder')
  const folder = items.find(item => item.key === 'showInFolder')
  return <>
    {children?.(folder ? [...other, folder] : other)}
    {children && <MenuSeparator />}
    {reading.state !== 'unknown' && !sha
      ? <MenuItem icon={<AppWindow size={15} />} data-testid="file-open-with" disabled>{labels.open}</MenuItem>
      : <MenuSubmenu label={labels.open} icon={<AppWindow size={15} />} data-testid="file-open-with"
          popupClassName="w-[260px]" onIntent={() => { if (sha) void filePrograms.prefetch(source, sha) }}>
          <Programs source={source} sha={sha} run={run} />
        </MenuSubmenu>}
    {command('reveal', translateSessionMessage(REVEAL_LABEL_KEY), <FolderOpen size={15} />)}
    {command('copy', labels.path, <Copy size={15} />)}
    {saveAs ? command('saveAs', labels.saveAs, <Download size={15} />)
      : original && !choice('download') ? <MenuItem data-testid="file-download" icon={<Download size={15} />}
          disabled={original.disabled} onClick={original.onSelect}>{original.label}</MenuItem>
      : command('download', labels.download, <Download size={15} />)}
  </>
}
