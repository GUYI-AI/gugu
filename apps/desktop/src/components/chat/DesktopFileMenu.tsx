import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { fileRefKey } from '@gugu/core/shared/fileResolver'
import type { FileOption, FilePick } from '../../../shared/chat-file-actions'
import { AppWindow, Copy, FolderOpen } from '@/lib/icons'
import { desktopFileOptions } from '@/lib/fileAccess'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '@/lib/log'
import { useToast } from '../toastContext'
import { MenuItem, MenuSeparator, MenuSubmenu } from '../ui/Menu'

const log = rendererLogger('chat/file-menu')

/** Lives inside an open menu. The preview and the message use the same actions, including file links. */
export function DesktopFileMenu({ source, close }: { source?: AttachmentSource; close?: () => void }) {
  const ref = source && attachmentFileRef(source)
  if (!source || !ref || !globalThis.window?.electronAPI) return null
  const as = source.kind === 'message' ? source.as : undefined
  return <FileRows key={JSON.stringify([fileRefKey(ref), as])} source={source} close={close} />
}

function FileRows({ source, close }: { source: AttachmentSource; close?: () => void }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const [request] = useState(() => desktopFileOptions(source))
  const [rows, setRows] = useState<FileOption[]>([])
  useEffect(() => {
    if (!request) return
    let active = true
    void request().then(items => { if (active) setRows(items) }, (error: unknown) => {
      if (active) log.warn({ error }, 'File actions unavailable')
    })
    return () => { active = false }
  }, [request])
  if (!request || !rows.length) return null
  const run = (pick: FilePick) => {
    close?.()
    void request(pick).catch((error: unknown) => toast(messageForUser(error, {
      fallback: t('linkPill.fileUnavailable'), scope: 'file-menu',
    }), 'error'))
  }
  return <>
    {rows.map(row => 'choices' in row
      ? <MenuSubmenu key="open" label={row.label} icon={<AppWindow size={15} />} data-testid="file-open-with">
          {row.choices.map(({ label, pick }, index) => <MenuItem key={index} onClick={() => run(pick)}>{label}</MenuItem>)}
        </MenuSubmenu>
      : <MenuItem key={row.pick.action} data-testid={'file-' + row.pick.action}
          icon={row.pick.action === 'copy' ? <Copy size={15} /> : <FolderOpen size={15} />}
          onClick={() => run(row.pick)}>{row.label}</MenuItem>)}
    <MenuSeparator />
  </>
}
