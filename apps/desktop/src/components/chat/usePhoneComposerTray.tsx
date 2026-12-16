import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { focusComposer } from '@/lib/focusComposer'
import { Plus } from '@/lib/icons'
import { PhoneComposerActions, PhoneComposerControl } from '@/mobile/composer/PhoneComposerControls'
import { PhoneAttachPanel } from './PhoneAttachPanel'
import { PhoneComposerPanel } from './PhoneComposerPanel'
import { PhoneComposerExpressionButton } from './PhoneComposerExpressions'
import { PhoneRecentPhotos } from './PhoneRecentPhotos'
import { openRecentPhotos, useRecentPhotos } from './useRecentPhotos'
import { usePhoneTray } from './use-phone-tray'
import { usePhonePickerTransition } from './use-phone-picker-transition'
import type { RecentPhoto } from '@/mobile/phone-device/recentPhotos'
import './phone-chat-dock.css'

type Kind = 'attachments' | 'expressions'

/** Expressions replace the keyboard. Attachments open a sheet above the unchanged conversation. */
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
  const panelOpen = mobile && expressionsOpen
  const close = useCallback(() => setPicker(null), [])
  const { returnToKeyboard, cancelReturn, pickerHeight, occupiedHeight } = usePhonePickerTransition(mobile, panelOpen, close)
  const { tray, onFallen } = usePhoneTray({ animated: mobile && animated && !attachOpen, scope, keyboardUp: occupiedHeight > 0,
    open: panelOpen })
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
    if (kind === 'expressions' && expressionsOpen) {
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
  const actions = (controls?: ReactNode, attachable = true, voiceCall?: ReactNode) => <PhoneComposerActions controls={controls}>
    {voiceCall}
    <PhoneComposerExpressionButton open={expressionsOpen} disabled={!enabled} controls={panelOpen ? panelId : undefined} onClick={() => toggle('expressions')} />
    {attachable && <PhoneComposerControl label={t('composer.attach')} icon={<Plus />} menuExpanded={attachOpen}
      disabled={!enabled} testId="chat-composer-attach-menu" data-phone-attachment="" onClick={() => toggle('attachments')} />}
  </PhoneComposerActions>
  const pick = (files: FileList | null) => onPhotos(Array.from(files ?? []))
  // 照片 = 系统相册(只写 image/*:写多个类型时 Android 壳退回成文件选择器);拍摄 = 直接开相机。
  const photoInputs = mobile && <>
    <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
  </>
  const panel = ({ expressions, recent }: {
    expressions: ReactNode
    /** The recent photos row: which are in the draft, and taking one back out. Absent while it cannot take photos. */
    recent?: { key: string; selected: ReadonlySet<string>; onRemove: (photo: RecentPhoto) => void }
  }) => attachOpen ? <PhoneAttachPanel onClose={close}
    onPhotos={() => photoInput.current?.click()} onCamera={() => cameraInput.current?.click()} onFile={() => fileInput.current?.click()}>
    {recent && <PhoneRecentPhotos key={recent.key} photos={recentPhotos} selected={recent.selected}
      onSelect={(photo, file) => onPhotos([file], photo.id)} onRemove={recent.onRemove} />}
  </PhoneAttachPanel> : tray && <PhoneComposerPanel id={panelId} onClose={close} motion={tray.motion} onFallen={onFallen}
    height={pickerHeight} occupied={occupiedHeight}>{expressions}</PhoneComposerPanel>
  return { expressionsOpen, expressionsShown: shown, trayTurn: tray?.turn, openExpressions: () => open('expressions'), close, dismiss, actions, photoInputs, panel }
}
