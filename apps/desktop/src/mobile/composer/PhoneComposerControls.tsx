import { useCallback, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ChevronDown, ChevronLeft, ChevronUp, X } from '@/lib/icons'
import { useBackLayer } from '@/components/ui/sheetStack'
import { preserveComposerFocus, preservePanelComposerFocus } from './composer-focus'
import { PhoneViewportContext } from '../usePhoneViewport'
import '../../components/session-watch/create-controls-catalog'
import './phone-composer-controls.css'

export function PhoneComposerControlRow({ children, conversationKey, keepVisibleWhileEditing = false }: { children: ReactNode; conversationKey?: string; keepVisibleWhileEditing?: boolean }) {
  return <ComposerControlRow key={conversationKey} keepVisibleWhileEditing={keepVisibleWhileEditing}>{children}</ComposerControlRow>
}

function ComposerControlRow({ children, keepVisibleWhileEditing }: { children: ReactNode; keepVisibleWhileEditing: boolean }) {
  const row = useRef<HTMLDivElement>(null)
  const [editorFocused, setEditorFocused] = useState(false)
  const [hasDraft, setHasDraft] = useState(false)
  const [empty, setEmpty] = useState(false)
  const keyboardVisible = useContext(PhoneViewportContext)?.keyboardVisible
  const editing = keyboardVisible ?? editorFocused
  useLayoutEffect(() => {
    const scope = row.current?.closest('[data-slot="composer"], [data-chat-composer], [data-chat-composer-host], [data-chat-bottom-dock], .gg-aw-create-host')
    if (!scope) return
    const update = () => {
      const editor = scope.querySelector('[data-slot="composer-input"] [contenteditable], [data-slot="composer-input"] textarea')
      const text = editor instanceof HTMLTextAreaElement ? editor.value : editor?.textContent ?? ''
      const hasAttachments = !!scope.querySelector('[data-slot="composer-attachments"]')
      setHasDraft(!!text.trim() || hasAttachments)
      setEditorFocused(editor?.contains(document.activeElement) ?? false)
    }
    const afterBlur = () => queueMicrotask(update)
    update()
    scope.addEventListener('focusin', update)
    scope.addEventListener('focusout', afterBlur)
    scope.addEventListener('input', update)
    const observer = new MutationObserver(update)
    observer.observe(scope, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect(); scope.removeEventListener('input', update); scope.removeEventListener('focusin', update); scope.removeEventListener('focusout', afterBlur) }
  }, [])
  // A row whose controls all render nothing collapses (phone-composer-controls.css has no :has() for it).
  useLayoutEffect(() => {
    const next = !row.current?.querySelector('.gg-phone-composer-controls-items > *')
    if (next !== empty) setEmpty(next)
  }, [children, empty])
  const hidden = empty || (!keepVisibleWhileEditing && (editing || hasDraft))
  // Tell the composer whether this row is up: when Work holds an agent chat's permissions, the key below the draft stands in
  // for it while it is folded (phone-chat-dock.css). An attribute, not `:has()` on the composer (check-css-parses).
  useLayoutEffect(() => {
    const composer = hidden ? null : row.current?.closest('[data-slot="composer"]')
    composer?.setAttribute('data-phone-menu-row', '')
    return () => composer?.removeAttribute('data-phone-menu-row')
  }, [hidden])
  // A shown, non-empty row is the top band of the composer stack: jump-to-latest stands above it (thread-scroll-to-bottom).
  return <div ref={row} className="gg-phone-composer-controls" data-phone-composer-controls="" data-editing={editing || undefined}
    hidden={hidden}>
    <div className="gg-phone-composer-controls-items" data-composer-top-band={hidden ? undefined : 'menu'}>{children}</div>
  </div>
}

export function PhoneComposerControl({ label, icon, active, dot, disabled, onClick, testId, buttonRef, menuExpanded, menuArrow, caption, labelContent, ref, ...trigger }: {
  label: string; caption?: string; labelContent?: ReactNode; icon?: ReactNode; active?: boolean; disabled?: boolean
  /** Unread behind this control, chat-list rule: 'call' (calls you) is red, 'news' is grey. */
  dot?: 'call' | 'news'
  /** Absent when the control is a menu's Trigger (PhoneRoomMenu): the menu gives it its press, ref and ARIA state. */
  onClick?: () => void; testId: string; buttonRef?: RefObject<HTMLButtonElement | null>; menuExpanded?: boolean; menuArrow?: ReactNode
} & Omit<ComponentProps<typeof Button>, 'children' | 'onClick' | 'className' | 'variant'>) {
  const arrowDown = caption ? !menuExpanded : menuExpanded
  const value = <span className="gg-phone-composer-control-label" title={caption ? label : undefined}>{labelContent ?? label}</span>
  const signal = dot && <span className="gg-phone-composer-control-dot" data-tone={dot} />
  return <Button ref={ref ?? buttonRef} variant="ghost" className="gg-phone-composer-control gap-1" disabled={disabled}
    aria-label={caption ? `${caption} ${label}` : labelContent ? label : undefined} aria-haspopup={menuExpanded === undefined ? undefined : 'dialog'} aria-expanded={menuExpanded}
    data-testid={testId} data-active={active || undefined} onClick={onClick} {...trigger}>
    {(caption || menuExpanded === undefined) && icon}{value}
    {menuExpanded !== undefined && (menuArrow ?? (arrowDown
      ? <ChevronDown data-phone-menu-direction="down" aria-hidden />
      : <ChevronUp data-phone-menu-direction="up" aria-hidden />))}{signal}
  </Button>
}

export function PhoneComposerSheet({ open, onClose, onBack, title, titleCount, children, footer, testId, anchor, className }: {
  open: boolean; onClose: () => void; title: string; titleCount?: number; children: ReactNode; footer?: ReactNode; testId: string
  /** Child navigation returns one level; the persistent top-right Close dismisses the whole panel. */
  onBack?: () => void
  /** A short model/device menu grows above its row; long lists use the bottom sheet. */
  anchor?: RefObject<HTMLButtonElement | null>; className?: string
}) {
  const { t } = useTranslation('mobileCreateControls')
  const shade = useRef<HTMLDivElement | null>(null)
  const popup = useRef<HTMLDivElement | null>(null)
  const compact = !!anchor
  // The phone shell's own height (@@@phone-keyboard-inset): in the app the keyboard does not shrink the visual viewport.
  const shell = useContext(PhoneViewportContext)
  const shellHeight = shell?.viewportHeight ?? null, shellTop = shell?.viewportOffsetTop ?? 0
  const measure = useCallback(() => {
    const viewport = window.visualViewport
    const left = viewport?.offsetLeft ?? 0, top = shellHeight === null ? viewport?.offsetTop ?? 0 : shellTop
    const width = viewport?.width ?? innerWidth, height = shellHeight ?? viewport?.height ?? innerHeight
    const anchorTop = anchor?.current?.getBoundingClientRect().top ?? 0
    const rowLeft = anchor?.current?.closest('[data-phone-composer-controls]')?.getBoundingClientRect().left
    const inset = compact && rowLeft !== undefined ? Math.max(12, rowLeft - left) : 12
    // When the keyboard leaves little room above the row, use the visible viewport's bottom.
    const above = anchorTop - top - 20, anchored = compact && above >= 144
    const geometry = [
      [shade.current, { left, top, width, height }],
      [popup.current, { left: left + inset, top: anchored ? anchorTop - 8 : top + height - 8,
        width: Math.max(0, Math.min(compact ? 320 : Infinity, width - inset - 12)),
        'max-height': Math.min(compact ? 440 : 500, Math.max(0, anchored ? above : height - 24)) }],
    ] as const
    for (const [element, values] of geometry) {
      for (const [name, value] of Object.entries(values)) element?.style.setProperty(`--phone-control-${name}`, `${value}px`)
    }
  }, [anchor, compact, shellHeight, shellTop])
  const setShade = useCallback((element: HTMLDivElement | null) => { shade.current = element; measure() }, [measure])
  const setPopup = useCallback((element: HTMLDivElement | null) => { popup.current = element; measure() }, [measure])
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
  return <Dialog.Root open={open} modal={false} disablePointerDismissal onOpenChange={(next, details) => {
    if (next) return
    if (details.reason === 'escape-key' && onBack) { details.cancel(); onBack(); return }
    onClose()
  }}>
    {open ? <Dialog.Portal>
      <div ref={setShade} className="gg-phone-composer-shade"
        onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={onClose} />
      <Dialog.Popup ref={setPopup} className={['gg-phone-composer-sheet', className].filter(Boolean).join(' ')} data-testid={testId} data-compact={compact || undefined}
        initialFocus={true} finalFocus={false} aria-modal={false}
        onPointerDownCapture={preservePanelComposerFocus} onMouseDownCapture={preservePanelComposerFocus}>
        {!compact && <div className="gg-phone-composer-sheet-handle" aria-hidden="true" />}
        <div className="gg-phone-composer-sheet-head">
          {onBack && <IconButton size="lg" aria-label={t('back')} className="gg-phone-composer-sheet-back"
            data-testid={`${testId}-back`}
            onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={onBack}><ChevronLeft /></IconButton>}
          <Dialog.Title aria-label={titleCount === undefined ? undefined : `${title} ${titleCount}`}>{title}{titleCount !== undefined && <span className="gg-phone-composer-sheet-count">{titleCount}</span>}</Dialog.Title>
          <IconButton size="lg" aria-label={t('close')} className="gg-phone-composer-sheet-close"
            data-testid={`${testId}-close`}
            onPointerDown={preserveComposerFocus} onMouseDown={preserveComposerFocus} onClick={onClose}><X /></IconButton>
        </div>
        <div className="gg-phone-composer-sheet-list">{children}</div>
        {footer && <div className="gg-phone-composer-sheet-footer">{footer}</div>}
      </Dialog.Popup>
    </Dialog.Portal> : null}
  </Dialog.Root>
}
