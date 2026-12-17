import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneChatCamera, PhoneChatImage } from '@/lib/icons'
import { PhoneFolderGlyph } from '@/mobile/composer/PhoneSessionGlyphs'
import { Button } from '../ui/Button'
import './phoneAttach.css'

/** The attachment tray's content, in the keyboard's place below the controls row: photos, camera, file, then recent photos. */
export function PhoneAttachPanel({ onClose, onPhotos, onCamera, onFile, children }: {
  onClose: () => void; onPhotos: () => void; onCamera: () => void; onFile: () => void
  children?: ReactNode
}) {
  const { t } = useTranslation('messaging')
  const entries = [
    { id: 'photos', label: t('composer.photos'), icon: <PhoneChatImage />, pick: onPhotos },
    { id: 'camera', label: t('composer.camera'), icon: <PhoneChatCamera />, pick: onCamera },
    { id: 'file', label: t('composer.file'), icon: <PhoneFolderGlyph />, pick: onFile },
  ]
  return <div className="gg-phone-attach" role="group" aria-label={t('composer.attachmentsMenu')} data-testid="chat-composer-attach-panel">
    <div className="gg-phone-attach-actions">
      {entries.map(({ id, label, icon, pick }) => (
        <Button key={id} variant="ghost" data-testid={`chat-composer-attach-${id}`} onClick={() => { onClose(); pick() }}>
          <span aria-hidden>{icon}</span>{label}
        </Button>
      ))}
    </div>
    {children}
  </div>
}
