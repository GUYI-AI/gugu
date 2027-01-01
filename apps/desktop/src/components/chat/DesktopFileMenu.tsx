import type { ReactNode } from 'react'
import { replica, useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { fileRefKey } from '@gugu/core/shared/fileResolver'
import type { FileOption, FilePick } from '../../../shared/chat-file-actions'
import { AppWindow, Copy, Download, FolderOpen, MoreHorizontal } from '@/lib/icons'
import { desktopFileOptions } from '@/lib/fileAccess'
import { messageForUser } from '@/lib/userFacingError'
import { useToast } from '../toastContext'
import type { MessageActionItem } from './messageActionItems'
import { hostCatalog } from '../../../shared/host-localization'
import { FALLBACK_LOCALE, matchSupportedLocale } from '../../../shared/locale'
import { REVEAL_LABEL_KEY } from '@renderer/lib/local-file-actions'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { MenuFold, MenuItem, MenuSeparator, MenuSubmenu } from '../ui/Menu'
import { menuLayout } from '../../session/shared/menu-table'
import { rpc } from '@renderer/lib/ipc'
import { platform } from '@/platform'
import { notifyCopied } from '@/lib/copyFeedback'
import type { FileTarget, LocalFile } from './fileTarget'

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

/** What this computer opens a path with, as its system says for the file's type (@@@file-handlers), its default first. */
const pathPrograms = replica({
  name: 'fileOpenHandlers',
  scope: 'device',
  read: (_owner, path: string) => rpc.app.fileHandlers({ path }),
  fresh: 5 * 60 * 1000,
})

type Program = { key: string; label: string; icon?: string; run: () => void }

function ProgramRows({ programs }: { programs: Program[] | 'loading' | 'failed' }) {
  const { t } = useTranslation('messaging')
  if (programs === 'loading') return <MenuItem disabled>{t('common.loading')}</MenuItem>
  if (programs === 'failed') return <MenuItem disabled>{t('linkPill.fileUnavailable')}</MenuItem>
  if (!programs.length) return <MenuItem disabled>{t('header.noApps')}</MenuItem>
  return <>{programs.map(({ key, label, icon, run }) =>
    <MenuItem key={key} icon={icon ? <img src={icon} width={18} height={18} alt="" draggable={false} /> : <AppWindow size={15} />}
      onClick={run}>{label}</MenuItem>)}</>
}

function Programs({ source, sha, run }: { source: AttachmentSource; sha?: string; run: (pick: FilePick) => void }) {
  const reading = useReplica(filePrograms, sha ? [source, sha] : null)
  if (reading.state === 'unknown') return <ProgramRows programs="loading" />
  if (reading.state === 'error' || reading.error) return <ProgramRows programs="failed" />
  const programs = reading.value.find(row => 'choices' in row)
  if (!programs) return <ProgramRows programs={[]} />
  return <ProgramRows programs={programs.choices.map(({ icon, label, pick }) =>
    ({ key: pick.action === 'open' ? pick.handler : label, label, icon, run: () => run(pick) }))} />
}

type MenuOptions = {
  close?: () => void
  items?: MessageActionItem[]
}

/**
 * @@@one-file-menu - The one list of what this computer does with a file: Open With, Show in Finder, Copy Local Path,
 * Download. Every menu about a file (a message, its preview, a link, a task's output, the image viewer) mounts this and
 * says only which file and hands its own rows (`items`: Reply, Forward…) as data, drawn above by the same row as the
 * file's. ❌ A caller drawing a row itself: one menu, one look.
 */
export function DesktopFileMenu({ source, ...props }: MenuOptions & { source?: FileTarget }) {
  const plain = () => <ActionRows items={props.items} close={props.close} />
  if (!source || !globalThis.window?.electronAPI) return plain()
  if (source.kind === 'local') return <LocalRows file={source} {...props} />
  const ref = attachmentFileRef(source)
  if (!ref) return plain()
  const as = source.kind === 'message' ? source.as : undefined
  return <ChatRows key={JSON.stringify([fileRefKey(ref), as])} source={source} {...props} />
}

function useFileLabels() {
  const { i18n } = useTranslation('messaging')
  return hostCatalog(matchSupportedLocale(i18n.resolvedLanguage) ?? FALLBACK_LOCALE).fileActions
}

/** The rows a file's menu takes over from its caller's: it draws its own. */
const without = (items: MessageActionItem[], ...keys: string[]) => items.filter(item => !keys.includes(item.key))

/** A menu's own rows above, the file's system rows below, in one order for every file. */
function SystemRows({ rows, folder, close, openWith, reveal, copy, save }: Pick<MenuOptions, 'close'> & {
  rows: MessageActionItem[]; folder?: MessageActionItem; openWith: ReactNode; reveal: ReactNode; copy: ReactNode; save: ReactNode
}) {
  const other = folder ? [...rows, folder] : rows
  return <>
    <ActionRows items={other} close={close} />
    {other.length > 0 && <MenuSeparator />}
    {openWith}
    {reveal}
    {copy}
    {save}
  </>
}

function ActionRow({ item, close, testId = 'message-action-' + item.key }: { item: MessageActionItem; close?: () => void; testId?: string }) {
  return <MenuItem data-testid={testId} icon={<item.icon size={15} />} disabled={item.disabled} danger={item.danger}
    onClick={item.onSelect ? () => { item.onSelect?.(); close?.() } : undefined}>{item.label}</MenuItem>
}

/** A caller's rows, its folded and destructive ones under More (menu-table.ts @@@menu-order). */
function ActionRows({ items = [], close }: MenuOptions) {
  const { t } = useTranslation('messaging')
  const { top, more } = menuLayout(items)
  const row = (item: MessageActionItem) => <ActionRow key={item.key} item={item} close={close} />
  return <>
    {top.map(row)}
    {more.length > 0 && <MenuFold icon={<MoreHorizontal size={15} />} label={t('message.actions.more')} data-testid="message-action-more">{more.map(row)}</MenuFold>}
  </>
}

function LocalRows({ file, close, items = [] }: MenuOptions & { file: LocalFile }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const labels = useFileLabels()
  const download = items.find(item => item.key === 'download')
  const fail = (error: unknown) => toast(messageForUser(error), 'error')
  const does = (work: () => unknown) => () => { close?.(); void work() }
  const open = (handler: string) => does(() => rpc.app.openFileWith({ path: file.path, handler })
    .then(result => { if (!result.success) fail(result.error) }, fail))
  return <SystemRows rows={without(items, 'download', 'copyLink')} close={close}
    openWith={file.open
      ? <MenuSubmenu label={labels.open} icon={<AppWindow size={15} />} data-testid="file-open-with" wide
          onIntent={() => { void pathPrograms.prefetch(file.path) }}><PathPrograms path={file.path} run={open} /></MenuSubmenu>
      : <MenuItem icon={<AppWindow size={15} />} data-testid="file-open-with" disabled>{labels.open}</MenuItem>}
    reveal={<MenuItem data-testid="file-reveal" icon={<FolderOpen size={15} />} disabled={!file.reveal}
      onClick={file.reveal ? does(file.reveal) : undefined}>{translateSessionMessage(REVEAL_LABEL_KEY)}</MenuItem>}
    copy={<MenuItem data-testid="file-copy" icon={<Copy size={15} />}
      onClick={does(() => platform.writeClipboardText(file.path).then(() => notifyCopied(t('message.copied')), fail))}>{labels.path}</MenuItem>}
    save={download && <ActionRow item={download} testId="file-download" />} />
}

function PathPrograms({ path, run }: { path: string; run: (handler: string) => () => void }) {
  const reading = useReplica(pathPrograms, [path])
  const programs = reading.state === 'value' ? reading.value.map(({ id, label }) => ({ key: id, label, run: run(id) }))
    : reading.state === 'error' ? 'failed' : 'loading'
  return <ProgramRows programs={programs} />
}

function ChatRows({ source, close, items = [] }: MenuOptions & { source: AttachmentSource }) {
  const { toast } = useToast()
  const labels = useFileLabels()
  const reading = useReplica(fileMenu, [source])
  const request = desktopFileOptions(source)
  if (!request) return <ActionRows items={items} close={close} />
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
  return <SystemRows rows={without(items, 'download', 'showInFolder')} folder={items.find(item => item.key === 'showInFolder')} close={close}
    openWith={reading.state !== 'unknown' && !sha
      ? <MenuItem icon={<AppWindow size={15} />} data-testid="file-open-with" disabled>{labels.open}</MenuItem>
      : <MenuSubmenu label={labels.open} icon={<AppWindow size={15} />} data-testid="file-open-with"
          wide onIntent={() => { if (sha) void filePrograms.prefetch(source, sha) }}>
          <Programs source={source} sha={sha} run={run} />
        </MenuSubmenu>}
    reveal={command('reveal', translateSessionMessage(REVEAL_LABEL_KEY), <FolderOpen size={15} />)}
    copy={command('copy', labels.path, <Copy size={15} />)}
    save={saveAs ? command('saveAs', labels.saveAs, <Download size={15} />)
      : original && !choice('download') ? <ActionRow item={original} testId="file-download" />
      : command('download', labels.download, <Download size={15} />)} />
}
