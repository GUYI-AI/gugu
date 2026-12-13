import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGlyphSwap } from '@gugu/session-ui/react/components'
import { focusComposer } from '@/lib/focusComposer'
import { PhoneChatCamera, PhoneChatImage, PhoneChatPaperclip } from '@/lib/icons'
import { ComposerToolbarButton } from './ComposerAttachButton'
import { PhoneAttachPanel } from './PhoneAttachPanel'
import { PhoneComposerPanel } from './PhoneComposerPanel'
import { PhoneComposerExpressionButton, PhoneComposerKeyboardIcon } from './PhoneComposerExpressions'
import { PhoneRecentPhotos } from './PhoneRecentPhotos'
import { openRecentPhotos, useRecentPhotos } from './useRecentPhotos'
import { usePhoneTray } from './use-phone-tray'
import { usePhonePickerTransition } from './use-phone-picker-transition'
import type { RecentPhoto } from '@/mobile/phone-device/recentPhotos'
import './phone-chat-dock.css'

type Kind = 'attachments' | 'expressions'

/**
 * The phone composer's one tray, in every conversation (group, topic, thread, private chat, agent session): its
 * expressions and attachment keys, and under the draft, in the keyboard's measured place, the expressions or the
 * photos, camera and file. The caller says where picked files go and what the expressions panel holds.
 */
export function usePhoneComposerTray({ mobile, enabled, animated, scope, input, fileInput, onPhotos, onOpenChange }: {
  mobile: boolean
  /** The keys work and an open tray stays open. */
  enabled: boolean
  animated: boolean
  /** A tray belongs to one scope (account, conversation, audience); another scope closes it. */
  scope: string
  input: RefObject<HTMLElement | null>
  fileInput: RefObject<HTMLInputElement | null>
  onPhotos: (files: File[], recentPhotoId?: string) => void
  /** The tray holds a place in the column from opening until it has fallen. */
  onOpenChange?: (open: boolean) => void
}) {
  const { t } = useTranslation('messaging')
  const [picker, setPicker] = useState<{ kind: Kind; scope: string } | null>(null)
  const panelId = useId()
  const photoInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const recentPhotos = useRecentPhotos(mobile ? panelId : null)
  const active = enabled && picker?.scope === scope ? picker.kind : null
  const expressionsOpen = active === 'expressions'
  const attachOpen = mobile && active === 'attachments'
  const panelOpen = mobile && (attachOpen || expressionsOpen)
  const close = useCallback(() => setPicker(null), [])
  const { returnToKeyboard, cancelReturn, pickerHeight, occupiedHeight } = usePhonePickerTransition(mobile, panelOpen, close)
  const { tray, onFallen } = usePhoneTray({ animated: mobile && animated, scope, keyboardUp: occupiedHeight > 0,
    open: !panelOpen ? null : attachOpen ? 'attachments' : 'expressions' })
  const shown = tray !== null
  useLayoutEffect(() => {
    onOpenChange?.(shown)
    return () => onOpenChange?.(false)
  }, [shown, onOpenChange])
  useLayoutEffect(close, [scope, enabled, close])
  // 面板占的是键盘的位置:一点输入框(键盘要起来)就收起。
  useLayoutEffect(() => {
    const element = input.current
    if (!panelOpen || !element) return
    element.addEventListener('focus', returnToKeyboard)
    return () => element.removeEventListener('focus', returnToKeyboard)
  }, [panelOpen, returnToKeyboard, input])
  const open = (kind: Kind) => setPicker({ kind, scope })
  const toggle = (kind: Kind) => {
    if (active === kind) {
      returnToKeyboard()
      // Keep focus in the trusted click, not an effect: iOS requires the original gesture for its soft keyboard.
      focusComposer('composer-open', { mobileShell: true, target: () => input.current })
      return
    }
    cancelReturn()
    input.current?.blur()
    open(kind)
    if (kind === 'attachments') void openRecentPhotos(panelId)
  }
  const dismiss = () => {
    cancelReturn()
    close()
    input.current?.blur()
  }
  const controls = panelOpen ? panelId : undefined
  const keyboardLabel = t(attachOpen ? 'composerExpressions.keyboard' : 'composer.attach')
  const actions = {
    // The tray replaces the session row until its final frame, including while it falls.
    panelOpen: shown,
    expressions: <PhoneComposerExpressionButton open={expressionsOpen} disabled={!enabled} controls={controls} onClick={() => toggle('expressions')} />,
    attachment: <ComposerToolbarButton title={keyboardLabel} aria-label={keyboardLabel} aria-controls={controls} aria-expanded={attachOpen}
      disabled={!enabled} data-testid="chat-composer-attach-menu" data-phone-attachment="" data-phone-keyboard={attachOpen || undefined}
      onClick={() => toggle('attachments')}><PhoneGlyphSwap swapped={attachOpen} main={<PhoneChatPaperclip />} alt={<PhoneComposerKeyboardIcon />} /></ComposerToolbarButton>,
  }
  const pick = (files: FileList | null) => onPhotos(Array.from(files ?? []))
  // 照片 = 系统相册(只写 image/*:写多个类型时 Android 壳退回成文件选择器);拍摄 = 直接开相机。
  const photoInputs = mobile && <>
    <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
  </>
  const panel = ({ expressions, original, recent }: {
    expressions: ReactNode
    original?: ReactNode
    /** The recent photos row: which are in the draft, and taking one back out. Absent while it cannot take photos. */
    recent?: { key: string; selected: ReadonlySet<string>; onRemove: (photo: RecentPhoto) => void }
  }) => tray && <PhoneComposerPanel id={panelId} onClose={close} motion={tray.motion} onFallen={onFallen}
    height={tray.kind === 'attachments' && !recentPhotos.length ? 'attach-bar' : pickerHeight} occupied={occupiedHeight}>
    {tray.kind === 'attachments' ? <PhoneAttachPanel key={tray.turn} onClose={close} entries={[
      { id: 'photos', label: t('composer.photos'), icon: <PhoneChatImage />, onSelect: () => photoInput.current?.click() },
      { id: 'camera', label: t('composer.camera'), icon: <PhoneChatCamera />, onSelect: () => cameraInput.current?.click() },
      { id: 'file', label: t('composer.file'), icon: <PhoneChatPaperclip />, onSelect: () => fileInput.current?.click() },
    ]} original={original}>
      {recent && <PhoneRecentPhotos key={recent.key} photos={recentPhotos} selected={recent.selected}
        onSelect={(photo, file) => onPhotos([file], photo.id)} onRemove={recent.onRemove} />}
    </PhoneAttachPanel> : expressions}
  </PhoneComposerPanel>
  return { expressionsOpen, trayKind: tray?.kind, trayTurn: tray?.turn, openExpressions: () => open('expressions'), close, dismiss, actions, photoInputs, panel }
}
