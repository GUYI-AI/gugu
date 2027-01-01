import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGlyphSwap } from '@gugu/session-ui/react/components'
import { focusComposer } from '@/lib/focusComposer'
import { PhoneChatKeyboard, Plus } from '@/lib/icons'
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

/**
 * The phone composer's one tray, in every conversation (group, topic, thread, private chat, agent session, New agent):
 * expressions and attachments both take the keyboard's measured place below the controls row, and switch in place with
 * the keyboard and with each other. The caller says where picked files go and what the expressions panel holds.
 */
export function usePhoneComposerTray({ mobile, enabled, animated, scope, input, fileInput, videos, onPhotos, onOpenChange }: {
  mobile: boolean
  /** The keys work and an open tray stays open. */
  enabled: boolean
  animated: boolean
  /** A tray belongs to one scope (account, conversation, audience); another scope closes it. */
  scope: string
  input: RefObject<HTMLElement | null>
  fileInput: RefObject<HTMLInputElement | null>
  /** The album offers videos too. Only where what is picked from it is made smaller before it goes (draftPhotos). */
  videos: boolean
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
  const panelOpen = mobile && active !== null
  // What the tray shows while it falls, after the picker has closed.
  const [shownKind, setShownKind] = useState<Kind>('expressions')
  if (mobile && active && active !== shownKind) setShownKind(active)
  const close = useCallback(() => setPicker(null), [])
  const { returnToKeyboard, cancelReturn, pickerHeight, occupiedHeight } = usePhonePickerTransition(mobile, panelOpen, close)
  const { tray, onFallen } = usePhoneTray({ animated: mobile && animated, scope, keyboardUp: occupiedHeight > 0, open: panelOpen })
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
    // From the keyboard the panel takes its place; from the other panel it swaps in where it is.
    if (!panelOpen) input.current?.blur()
    open(kind)
    if (kind === 'attachments') void openRecentPhotos(panelId)
  }
  const dismiss = () => {
    cancelReturn()
    close()
    input.current?.blur()
  }
  const keys = (attachable = true) => <>
    <PhoneComposerExpressionButton open={expressionsOpen} disabled={!enabled} controls={panelOpen ? panelId : undefined} onClick={() => toggle('expressions')} />
    {attachable && <PhoneComposerControl label={t(attachOpen ? 'composerExpressions.keyboard' : 'composer.attach')}
      icon={<PhoneGlyphSwap swapped={attachOpen} main={<Plus />} alt={<PhoneChatKeyboard aria-hidden />} />}
      aria-controls={attachOpen ? panelId : undefined} aria-expanded={attachOpen} disabled={!enabled}
      testId="chat-composer-attach-menu" data-phone-attachment="" data-phone-keyboard={attachOpen || undefined} onClick={() => toggle('attachments')} />}
  </>
  const actions = (controls?: ReactNode, attachable = true) => <PhoneComposerActions controls={controls}>{keys(attachable)}</PhoneComposerActions>
  const pick = (files: FileList | null) => onPhotos(Array.from(files ?? []))
  // 照片 = 系统相册(`videos` 时照片和视频一起选);拍摄 = 直接开相机拍照片。
  const photoInputs = mobile && <>
    <input ref={photoInput} type="file" accept={videos ? 'image/*,video/*' : 'image/*'} multiple hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { pick(event.target.files); event.target.value = '' }} />
  </>
  const panel = ({ expressions, recent }: {
    expressions: ReactNode
    /** The recent photos row: which are in the draft, and taking one back out. Absent while it cannot take photos. */
    recent?: { key: string; selected: ReadonlySet<string>; onRemove: (photo: RecentPhoto) => void }
  }) => tray && <PhoneComposerPanel id={panelId} onClose={close} motion={tray.motion} onFallen={onFallen}
    height={pickerHeight} occupied={occupiedHeight}>
    {shownKind === 'attachments' ? <PhoneAttachPanel key={tray.turn} onClose={close}
      onPhotos={() => photoInput.current?.click()} onCamera={() => cameraInput.current?.click()} onFile={() => fileInput.current?.click()}>
      {recent && <PhoneRecentPhotos key={recent.key} photos={recentPhotos} selected={recent.selected}
        onSelect={(photo, file) => onPhotos([file], photo.id)} onRemove={recent.onRemove} />}
    </PhoneAttachPanel> : expressions}
  </PhoneComposerPanel>
  const expressionsShown = shown && shownKind === 'expressions'
  return { expressionsOpen, expressionsShown, trayTurn: tray?.turn, openExpressions: () => open('expressions'), close, dismiss, keys, actions, photoInputs, panel }
}
