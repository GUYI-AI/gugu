import { useContext, type CSSProperties } from 'react'
import { CN_BUILD } from '@gugu/core/shared/region'
import { AiWritten } from './aiWritten'
import { metadataSeparator } from '@/i18n/format'
import { Download, Lock } from '@/lib/icons'
import { formatAttachmentSize, type AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentTypeKey } from '@gugu/core/shared/ui/attachmentType'
import { fileNameParts, fileRowStyle } from '@gugu/session-shared/file-row'
import { FileMark } from '@gugu/session-ui/file-mark'
import '@gugu/session-shared/file-row.css'
import type { ResourceContext } from '@/session/shared/resource-actions'
import { ResourceMenu } from '../ResourceMenu'
import { IconButton } from '../ui/IconButton'
import { useTranslation } from 'react-i18next'
import './fileAttachmentCard.css'

interface FileAttachmentCardProps {
  resource?: ResourceContext
  file: Pick<AttachmentMeta, 'fileName' | 'sizeBytes' | 'mimeType'> & { kind?: AttachmentMeta['kind'] }
  isMine?: boolean
  details?: string
  /** Its folder file refuses every change: a lock and 「只读」 before the size. */
  readOnly?: boolean
  onOpen?: () => void
  onDownload?: () => void
  downloadLabel?: string
}

/**
 * A document in a message: the task page's file row (`@gugu/session-shared/file-row`), so a file is one shape everywhere.
 * Opening is the row's main button; a download sits beside it in the row's end slot, never inside it.
 */
export function FileAttachmentCard({ file, isMine = false, details, readOnly = false, onOpen, onDownload, downloadLabel, resource }: FileAttachmentCardProps) {
  const { t } = useTranslation('messaging')
  const type = attachmentTypeKey(file)
  const name = fileNameParts(file.fileName)
  // First after the lock: the line is cut at its end, so the label must not be last.
  const aiWritten = useContext(AiWritten) && CN_BUILD
  const metadata = [readOnly ? t('attachmentView.readOnly') : null, aiWritten ? t('message.aiSent') : null, formatAttachmentSize(file.sizeBytes), type ? t(`attachmentView.types.${type}`) : null].filter(Boolean).join(metadataSeparator())
  const card = (
    <div className="gg-file-rows gg-hfile" data-mine={isMine || undefined} style={fileRowStyle() as CSSProperties}>
      <div className="gg-file-row" data-kind="file">
        <button type="button" data-pane-opener="" className="gg-file-row-main" onClick={onOpen} disabled={!onOpen} aria-label={file.fileName} title={file.fileName}>
          <span className="gg-file-row-icon">
            <FileMark name={file.fileName} mime={file.mimeType} off={file.kind === 'image'} />
          </span>
          <span className="gg-file-row-text">
            <span className="gg-file-row-name"><span>{name.stem}</span>{name.suffix}</span>
            <span className="gg-file-row-detail">{!details && readOnly ? <Lock size={12} aria-hidden="true" className="mr-0.5 inline-block align-[-1px]" /> : null}{details ?? metadata}</span>
          </span>
        </button>
        {onDownload && (
          <IconButton
            size="sm"
            className="gg-file-row-end gg-hdl -mr-1.5"
            title={downloadLabel}
            aria-label={downloadLabel ?? `Download ${file.fileName}`}
            onClick={(event) => { event.stopPropagation(); onDownload() }}
          >
            <Download size={16} aria-hidden="true" />
          </IconButton>
        )}
      </div>
    </div>
  )
  return resource ? <ResourceMenu resource={resource}>{card}</ResourceMenu> : card
}
