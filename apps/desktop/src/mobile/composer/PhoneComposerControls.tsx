import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { readsKeyboardInset } from '@gugu/session-ui/react/primitives'
import { Dialog } from '@/components/ui/Dialog'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { IconButton } from '@/components/ui/IconButton'
import { ChevronLeft, X } from '@/lib/icons'
import { PhoneBottomSheetHeader } from '../PhoneBottomSheetHeader'
import { useBackLayer } from '@/components/ui/sheetStack'
import { preserveComposerFocus, preservePanelComposerFocus } from './composer-focus'
import { PhoneViewportContext, readPhonePage } from '../usePhoneViewport'
import '../../components/session-watch/create-controls-catalog'
import './phone-composer-controls.css'

const DraftKeys = createContext<ReactNode>(null)

/** A DM has no room or session controls, so it only needs the draft keys. */
export function PhoneComposerActions({ controls, children }: { controls: ReactNode; children: ReactNode }) {
  return controls ? <DraftKeys.Provider value={children}>{controls}</DraftKeys.Provider>
    : <PhoneComposerControlRow hideWithKeyboard>{children}</PhoneComposerControlRow>
}

/**
 * The phone composer's row of keys under the draft, 32px high. A chat (`hideWithKeyboard`) puts it away while the native
 * keyboard is up, so the input area plus the keyboard stays within 5/9 of the screen; it comes back, with the draft as it
 * was, once the keyboard goes. Agent and task composers keep it: their model, device and permission are read while typing.
 */
export function PhoneComposerControlRow({ children, conversationKey, hideWithKeyboard = false }: { children: ReactNode; conversationKey?: string; hideWithKeyboard?: boolean }) {
  const draftKeys = useContext(DraftKeys)
  const row = useRef<HTMLDivElement>(null)
  const [empty, setEmpty] = useState(false)
  // Some capabilities render nothing. Do not leave an empty band or hide the fallback permission key.
  useLayoutEffect(() => {
    const items = row.current
    if (!items) return
    const composer = items.closest('[data-slot="composer"]')
    const sync = () => {
      setEmpty(!items.childElementCount)
      composer?.toggleAttribute('data-phone-menu-row', !!items.querySelector('[data-session-work]'))
    }
    const observer = new MutationObserver(sync)
    observer.observe(items, { childList: true })
    sync()
    return () => { observer.disconnect(); composer?.removeAttribute('data-phone-menu-row') }
  }, [conversationKey])
  // Away only while the native keyboard is up for the draft: the keyboard's own report (Android IME visibility), so a
  // hardware keyboard leaves the row; and the draft's focus, so a menu's search field keeps the row its menu grows from.
  const keyboardUp = useContext(PhoneViewportContext)?.keyboardVisible === true
  const drafting = useDraftFocus(hideWithKeyboard)
  return <div ref={readsKeyboardInset} className="gg-phone-composer-controls" data-phone-composer-controls="" hidden={empty || hideWithKeyboard && keyboardUp && drafting}>
    <div key={conversationKey} ref={row} className="gg-phone-composer-controls-items">{children}{draftKeys}</div>
  </div>
}

/** Whether a composer's draft has focus, followed only where it matters. */
function useDraftFocus(follow: boolean) {
  const [drafting, setDrafting] = useState(false)
  useLayoutEffect(() => {
    if (!follow) return
    const sync = () => setDrafting(!!document.activeElement?.closest('[data-slot="composer-input"]'))
    sync()
    document.addEventListener('focusin', sync)
    document.addEventListener('focusout', sync)
    return () => { document.removeEventListener('focusin', sync); document.removeEventListener('focusout', sync) }
  }, [follow])
  return drafting
}

/**
 * A key of the phone composer's toolbar. Its look is its own (phone-composer-controls.css): one rounded highlight, for an
 * open panel and for a press alike, so it takes the bare button rather than a button variant's surface states.
 */
export function PhoneComposerControl({ inHeader, label, icon, active, mark, disabled, onClick, testId, buttonRef, menuExpanded, ref, ...trigger }: {
  inHeader?: boolean
  ref?: Ref<HTMLButtonElement>
  label: string; icon?: ReactNode; active?: boolean; disabled?: boolean
  mark?: { calls: number; news: boolean }
  onClick?: () => void; testId: string; buttonRef?: RefObject<HTMLButtonElement | null>; menuExpanded?: boolean
} & Omit<ComponentProps<typeof ButtonPrimitive>, 'ref' | 'children' | 'onClick' | 'className'>) {
  const count = mark?.calls ?? 0
  const Control = inHeader ? IconButton : ButtonPrimitive
  return <Control ref={ref ?? buttonRef} type="button" data-phone-header-round={inHeader ? '' : undefined}
    className={inHeader ? undefined : 'gg-phone-composer-control'} disabled={disabled}
    aria-label={label} aria-description={count ? String(count) : undefined} aria-haspopup={menuExpanded === undefined ? undefined : 'dialog'}
    aria-expanded={menuExpanded} data-testid={testId} data-active={active || undefined} onClick={onClick} {...trigger}>
    {icon ?? label}
    {count > 0 ? <span className="gg-phone-topic-count" aria-hidden>{count > 99 ? '99+' : count}</span>
      : mark?.news && <span className="gg-phone-composer-control-dot" data-tone="news" aria-hidden />}
  </Control>
}

export function PhoneComposerSheet({ container, open, onClose, onBack, title, titleCount, children, footer, testId, anchor, className, taskPicker = false }: {
  open: boolean; onClose: () => void; title: string; titleCount?: number; children: ReactNode; footer?: ReactNode; testId: string
  /** Child navigation returns one level; the persistent top-right Close dismisses the whole panel. */
  onBack?: () => void
  /** A short model/device menu grows above its row; long lists use the bottom sheet. */
  container?: HTMLElement | null
  anchor?: RefObject<HTMLButtonElement | null>; className?: string; taskPicker?: boolean
}) {
  const { t } = useTranslation('mobileCreateControls')
  const shade = useRef<HTMLDivElement | null>(null)
  const popup = useRef<HTMLDivElement | null>(null)
  const compact = !!anchor
  // A page one level down is never shorter than the page it came from: the head and its close key stay under the finger.
  const rootHeight = useRef(0), drilled = !!onBack, drilledRef = useRef(drilled)
  drilledRef.current = drilled
  const shell = useContext(PhoneViewportContext)
  const measure = useCallback(() => {
    const { left, top, width, height } = readPhonePage(shell)
    const anchorTop = anchor?.current?.getBoundingClientRect().top ?? 0
    const rowLeft = anchor?.current?.closest('[data-phone-composer-controls]')?.getBoundingClientRect().left
    const edge = taskPicker ? 8 : 12
    const inset = compact && rowLeft !== undefined ? Math.max(edge, rowLeft - left) : edge
    // When the keyboard leaves little room above the row, use the visible viewport's bottom.
    const above = anchorTop - top - 20, anchored = compact && above >= 144
    const geometry = [
      [shade.current, { left, top, width, height }],
      [popup.current, { left: left + inset, top: anchored ? anchorTop - 8 : top + height - 8,
        width: Math.max(0, Math.min(compact ? 320 : Infinity, width - inset - edge)),
        'max-height': Math.min(compact ? 452 : 500, Math.max(0, anchored ? above : height - 24)) }],
    ] as const
    for (const [element, values] of geometry) {
      for (const [name, value] of Object.entries(values)) element?.style.setProperty(`--phone-control-${name}`, `${value}px`)
    }
  }, [anchor, compact, taskPicker, shell])
  const setShade = useCallback((element: HTMLDivElement | null) => { shade.current = element; measure() }, [measure])
  const setPopup = useCallback((element: HTMLDivElement | null) => {
    popup.current = element; measure()
    if (element) rootHeight.current = drilledRef.current ? 0 : element.offsetHeight
  }, [measure])
  useLayoutEffect(() => {
    if (!compact || !popup.current) return
    popup.current.style.setProperty('min-height', drilled ? `min(${rootHeight.current}px, var(--phone-control-max-height, 500px))` : '0')
    // Opened straight on a page below (/model, /effort), the root is first seen here.
    if (!drilled) rootHeight.current = popup.current.offsetHeight
  }, [compact, drilled])
  useBackLayer(onBack ?? onClose, open)
  useLayoutEffect(() => {
    if (!open) return
    measure()
    const viewport = window.visualViewport
    for (const event of ['resize', 'scroll']) viewport?.addEventListener(event, measure)
    window.addEventListener('resize', measure)
    return () => {
      for (const event of ['resize', 'scroll']) viewport?.removeEventListener(event, measure)
      window.removeEventListener('resize', measure)
    }
  }, [open, measure])
  const back = onBack && <IconButton size="lg" aria-label={t('back')} className="gg-phone-composer-sheet-back" data-phone-page-back=""
    data-testid={`${testId}-back`}
    onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={onBack}><ChevronLeft /></IconButton>
  const closeButtonProps = {
    'data-testid': `${testId}-close`, onPointerDown: preserveComposerFocus, onMouseDown: preserveComposerFocus,
  }
  const heading = <>{title}{titleCount !== undefined && <span className="gg-phone-composer-sheet-count">{titleCount}</span>}</>
  const titleLabel = titleCount === undefined ? undefined : `${title} ${titleCount}`
  return <Dialog.Root open={open} modal={false} disablePointerDismissal onOpenChange={(next, details) => {
    if (next) return
    if (details.reason === 'escape-key' && onBack) { details.cancel(); onBack(); return }
    onClose()
  }}>
    {open ? <Dialog.Portal container={container ?? undefined}>
      <div ref={setShade} className="gg-phone-composer-shade"
        onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={onClose} />
      <Dialog.Popup ref={setPopup} className={['gg-phone-composer-sheet', taskPicker && 'gg-phone-task-picker', className].filter(Boolean).join(' ')} data-testid={testId} data-compact={compact || undefined}
        // Controlled opens can have no Base UI trigger metadata; start on the frame unless opened by keyboard.
        initialFocus={interaction => interaction === 'keyboard' ? true : popup.current} finalFocus={false} aria-modal={false}
        onPointerDownCapture={preservePanelComposerFocus} onMouseDownCapture={preservePanelComposerFocus}>
        {compact ? <div className="gg-phone-composer-sheet-head" data-drilled={drilled || undefined}>
          {back}
          <Dialog.Title aria-label={titleLabel}>{heading}</Dialog.Title>
          <IconButton size="lg" aria-label={t('close')} className="gg-phone-composer-sheet-close"
            onClick={onClose} {...closeButtonProps}><X /></IconButton>
        </div> : <PhoneBottomSheetHeader leading={back} title={<Dialog.Title render={<span />} aria-label={titleLabel}>{heading}</Dialog.Title>}
          onClose={onClose} closeLabel={t('close')} closeButtonProps={closeButtonProps} />}
        <div className="gg-phone-composer-sheet-list">{children}</div>
        {footer && <div className="gg-phone-composer-sheet-footer">{footer}</div>}
      </Dialog.Popup>
    </Dialog.Portal> : null}
  </Dialog.Root>
}
