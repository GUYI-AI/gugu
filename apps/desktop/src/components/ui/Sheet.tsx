import { useContext, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import type { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useTranslation } from 'react-i18next'
import { readsKeyboardInset, UiPortalContainerProvider, useUiPopupZIndex } from '@gugu/session-ui/react/primitives'
import { cn } from '@/lib/cn'
import { useMobileShell } from '../../hooks/useMobileShell'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import { Dialog } from './Dialog'
import { sheetBackdropMotion, sheetContentMotion } from './sheetMotion'
import { SheetPopup, useBackLayer } from './sheetStack'
import { useKeyboardFollow } from '@/mobile/keyboardFollow'

// 几何归 `.gg-window-layer`(tokens.css @@@window-layer):铺在 Windows 标题栏行下面,不盖住窗口外框。
function sheetViewport(mobile: boolean, fullScreenMobile: boolean) {
  return cn(
    'gg-sheet-viewport gg-window-layer flex justify-center pointer-events-none',
    // The gliding layer carries this fixed extension (@@@keyboard-follow): no scrim shows between the card and a falling
    // keyboard. It never enlarges the popup's scroll area.
    mobile && !fullScreenMobile && 'after:fixed after:inset-x-0 after:top-full after:h-full after:bg-[var(--card)]',
  )
}

const sheetLayer = (popup: HTMLElement) => popup.parentElement

// 只对读屏可见:标题与关闭按钮必须存在于无障碍树,但不占视觉空间。
const visuallyHidden =
  'absolute h-px w-px overflow-hidden whitespace-nowrap border-0 p-0 -m-px [clip:rect(0,0,0,0)]'

// The host Escape / Android-back handling below shares one stack of open layers (sheetStack.ts): it
// preserves Gugu's nested-sheet contract — a child picker never closes its parent in the same key press.

// @@@1278-sheet — shared responsive Sheet/Dialog primitive.
//
// Desktop: a centered dialog (gugu's existing modal look — bordered card, pops in).
// Mobile (mobile shell / <720px): a bottom-sheet — full-width, anchored to the bottom edge, 32px
// top corners, 85dvh tall, sliding up from the bottom (max-sm Dialog→bottom-sheet
// pattern). Content taller than the sheet scrolls in the sheet itself
// (@@@sheet-scroll in sheetMotion.ts). One primitive, both presentations, so each migrated modal
// gets the mobile bottom-sheet for free while keeping its desktop dialog.
//
// Base UI supplies the behavior engine (focus trap/restore, inert background, nested Escape stack,
// accessible dialog semantics). Gugu keeps the public API, responsive geometry, motion, and tokens.

/**
 * @@@page-modal-frame — the frame of a whole page shown as a modal over the shell (设置、联系人、App 市场、一个 App 的页):
 * one size for all of them, so they read as one kind of place.
 * owner:「设置页太小了,可以大一点」→ 1000x680;10-16「设置页偏小,放大一点」→ 1080x760。宽度不写视口兜底:Sheet 自带
 * maxWidth:100%。高度必须自己兜 —— desktopHeight 是硬高度,矮窗口不给 maxHeight 就会顶出屏幕。
 * ❌ 别写成 min(1000px, ...):jsdom 的 cssstyle 不解析 min(),整条声明会被丢成空,尺寸回归就没人守了。
 * --z-settings:高于所有工作区弹窗,低于 --z-overlay(图片预览)与提示条 —— 页里弹出的提示 / 图片仍要可见(#1182)。
 */
export const PAGE_MODAL_FRAME = {
  fullScreenMobile: true,
  desktopWidth: '1080px',
  desktopMaxHeight: 'calc(100dvh - 64px)',
  desktopHeight: '760px',
  zIndex: 'var(--z-settings)',
  focusFrame: true,
} as const satisfies Partial<SheetProps>

interface SheetProps {
  open?: boolean
  onClosed?: () => void
  /** Dismiss the sheet (backdrop click, the ✕, or Escape all call this). */
  onClose: () => void
  /**
   * Optional Escape interception. Return `true` when the key was handled and the sheet should
   * remain open (for example, a multi-step flow going back one step). Returning a falsy value
   * falls through to `onClose`.
   */
  onEscape?: () => boolean
  children: ReactNode
  /** Desktop centered-dialog width. Mobile is always full-width. Default 'min(420px, 100%)'. */
  desktopWidth?: string
  /** Desktop centered-dialog max height. Mobile uses `mobileHeight`. */
  desktopMaxHeight?: string
  /**
   * Optional FIXED desktop height (e.g. '480px'). Use for dense panels whose layout assumes a
   * stable frame (a full-height nav rail): without it the card shrinks to content height and jumps
   * between sections. Still capped by `desktopMaxHeight` on short viewports. Omitted → content-height.
   */
  desktopHeight?: string
  /** Mobile bottom-sheet height. Default '85dvh'. Ignored when `fullScreenMobile`. */
  mobileHeight?: string
  /**
   * Dense panels (Settings / AgentSettings): on mobile use a full-screen sheet —
   * 100dvh, square corners (rounded-none) — instead of the 85dvh rounded bottom-sheet. Still
   * slides up from the bottom. Desktop is unchanged (centered dialog). Equivalent to
   * `max-sm:h-[100dvh] max-sm:rounded-none` for dense content.
   */
  fullScreenMobile?: boolean
  /**
   * 内容可变的向导流(如 CreateAgentModal 分步创建):mobile 底部 sheet 高度随内容自适应,
   * `mobileHeight`(默认 85dvh)只作上限——固定死高在内容少的步骤会留大片死空白(#1788 步骤化后暴露)。
   * 与 `fullScreenMobile` 互斥(全屏优先)。
   */
  mobileFitContent?: boolean
  /** Read-only phone sheets use the document viewport, outside any scroll/paint containment of their trigger. */
  mobileViewportRoot?: boolean
  /** data-testid on the content container (e2e). The container also carries data-sheet-mobile. */
  testId?: string
  /** Accessible label for the dialog. */
  ariaLabel?: string
  /** `false`: opening it leaves the keyboard where it is. */
  initialFocus?: DialogPrimitive.Popup.Props['initialFocus']
  /** Explicit focus target for a nested sheet to restore when it closes. */
  finalFocus?: DialogPrimitive.Popup.Props['finalFocus']
  /**
   * Focus the sheet itself when it opens, not its first control. A whole page (PAGE_MODAL_FRAME) opens this way: its
   * first control is the ✕, and a page reopened at startup (no click yet) drew the focus ring on it.
   */
  focusFrame?: boolean
  /**
   * Id of a Dialog.Title supplied by the caller inside the popup. When present, the caller's
   * visible title is the dialog's accessible name and Sheet does not add a second hidden title.
   */
  titleId?: string
  /** Dismiss when the backdrop is clicked. Default true. */
  closeOnBackdrop?: boolean
  /** Keep the scrim and outside dismissal, but let the underlying surface handle the same tap. */
  backgroundInteractive?: boolean
  /** Add the standard scrim when this sheet opens inside another dialog. 'soft': a small question's lighter scrim on
   *  the desktop, nested or not (the registered modals' one). */
  dimNested?: boolean | 'soft'
  /**
   * Stacking order. Default: just above the sheet it is opened from (each Sheet tells its content its layer), else
   * var(--z-modal) —— a dialog opened inside Settings or a page modal (--z-settings) is never drawn under it.
   * 非常规层传 var(--z-*) token（#1899），❌ 魔数。
   */
  zIndex?: number | string
}

function sheetInteraction(backgroundInteractive: boolean) {
  return backgroundInteractive
    ? { modal: false, ariaModal: undefined, backdropPointerEvents: 'none' } as const
    : { modal: true, ariaModal: true, backdropPointerEvents: undefined } as const
}

function useSheetLayer(mobile: boolean, mobileViewportRoot: boolean, zIndex: number | string) {
  const measuredViewport = useContext(PhoneViewportContext)
  const rootedMobile = mobile && mobileViewportRoot
  const viewport = rootedMobile ? null : measuredViewport
  const viewportStyle: CSSProperties = {
    alignItems: mobile ? 'flex-end' : 'center',
    padding: mobile ? 0 : '16px',
    zIndex,
    ...(mobile && viewport && viewport.viewportHeight !== null ? {
      top: viewport.viewportOffsetTop,
      bottom: 'auto',
      height: viewport.viewportHeight,
    } : {}),
    // Portaled outside the phone's viewport (an image viewer's sheets): stand on the keyboard as dialogs and drawers do.
    ...(mobile && !viewport ? { bottom: 'var(--phone-keyboard-inset, 0px)' } : {}),
  }
  return { viewport, viewportStyle, portalProps: rootedMobile ? { container: document.body } : {} }
}

export function Sheet({
  open = true, onClosed, onClose, onEscape, children,
  desktopWidth = 'min(420px, 100%)',
  desktopMaxHeight = 'min(560px, calc(100dvh - 32px))',
  desktopHeight,
  mobileHeight = '85dvh', fullScreenMobile = false, mobileFitContent = false, mobileViewportRoot = false,
  testId, ariaLabel, initialFocus, finalFocus, focusFrame = false, titleId,
  closeOnBackdrop = true, backgroundInteractive = false, dimNested = false, zIndex: zIndexProp,
}: SheetProps) {
  const { t } = useTranslation()
  const mobile = useMobileShell()
  // An explicit layer is the caller's choice; the default follows the surface it is opened from (useUiPopupZIndex).
  const layered = useUiPopupZIndex('var(--z-modal)')
  const zIndex = zIndexProp ?? layered
  const { viewport, viewportStyle, portalProps } = useSheetLayer(mobile, mobileViewportRoot, zIndex)
  // Back offers the caller an Escape step first. The sheet closes only if it goes unhandled.
  useBackLayer(() => { if (!onEscape?.()) onClose() }, open)
  const [popup, setPopup] = useState<HTMLElement | null>(null)
  // The keyboard moves the sheet's layer; the popup's own transform is its entrance. That slides a fixed distance — the
  // sheet's height when it opened (`--gg-sheet-enter-from`, read by gg-sheet-slide-up) — so a keyboard rising
  // mid-entrance does not re-base a `translateY(100%)` on the new height.
  useKeyboardFollow(popup, viewport, sheetLayer)
  useLayoutEffect(() => { popup?.style.setProperty('--gg-sheet-enter-from', `${popup.offsetHeight}px`) }, [popup])

  function sheetMobileStyle(): CSSProperties {
    const viewportHeight = mobile ? viewport?.viewportHeight ?? null : null
    return {
      width: '100%', maxWidth: '100%',
      background: fullScreenMobile ? 'var(--bg)' : 'var(--card)',
      // Dense panels go full-screen (max-sm:h-[100dvh] rounded-none); light dialogs are the
      // 85dvh rounded bottom-sheet; fit-content wizards hug their content (mobileHeight = cap only).
      height: fullScreenMobile ? viewportHeight ?? '100dvh' : mobileFitContent ? 'auto' : mobileHeight,
      // `100%`: a layer standing on the keyboard is shorter than the window, and the panel must not leave its top edge.
      maxHeight: viewportHeight === null ? (fullScreenMobile ? '100%' : `min(${mobileHeight}, 100%)`)
        : fullScreenMobile ? viewportHeight : `min(${mobileHeight}, ${viewportHeight}px)`,
      borderRadius: fullScreenMobile ? '0' : 'calc(var(--radius-control) + var(--spacing-lg)) calc(var(--radius-control) + var(--spacing-lg)) 0 0',
      // A full-screen page is laid over the shell, outside its status-bar padding (@@@mobile-safe-area-top): it keeps
      // the status bar clear itself, as the shell does, so no page inside has to.
      paddingBlockStart: fullScreenMobile ? 'env(safe-area-inset-top)' : undefined,
      paddingBlockEnd: 'env(safe-area-inset-bottom)',
    }
  }
  const interaction = sheetInteraction(backgroundInteractive)
  const backdropStyle: CSSProperties = { zIndex, ...(dimNested && { background: dimNested === 'soft' && !mobile ? 'var(--bg-overlay-soft)' : 'var(--bg-overlay-modal)' }),
    pointerEvents: interaction.backdropPointerEvents }
  const desktopStyle: CSSProperties = {
    width: desktopWidth, maxWidth: '100%',
    background: 'var(--card)',
    // `desktopHeight` (optional) pins a FIXED desktop frame for dense panels whose layout assumes a
    // stable height (e.g. a full-height nav rail) — without it the card would shrink to content and
    // jump between sections. `maxHeight` still caps it on short viewports. Omitted → content-height.
    height: desktopHeight,
    // 调用方的上限多按整窗写(`calc(100dvh - 32px)`);层在标题栏行下面时会矮一截,卡片不许顶出层去压回标题栏。
    maxHeight: `min(${desktopMaxHeight}, 100%)`,
    // 形状由这里唯一决定(原来是一个 prop,14 个调用点各拍一个数字)。#7333 视觉规范:较大的全局 Sheet / Dialog
    // 外壳 16(--radius-dialog),里面的卡片仍是 12 —— 所以是一个新名字,❌ 把 --radius-xl 一起放大。
    borderRadius: 'var(--radius-dialog)',
  }

  return (
    <Dialog.Root
      open={open}
      modal={interaction.modal}
      onOpenChangeComplete={(next) => { if (!next) onClosed?.() }}
      disablePointerDismissal={!closeOnBackdrop}
      onOpenChange={(open, details) => {
        if (!open) {
          if (details.reason === 'escape-key' && onEscape?.()) {
            details.cancel()
            return
          }
          onClose()
        }
      }}
    >
      {open ? <Dialog.Portal {...portalProps}>
        <Dialog.Backdrop
          forceRender
          // A full-screen phone page has no surrounding surface to dim. Keep the input shield, not a scrim that flashes through its exit.
          className={cn('gg-sheet-backdrop', sheetBackdropMotion, 'data-[sheet-mobile=true]:data-[sheet-fullscreen=true]:bg-transparent')}
          data-sheet-mobile={mobile ? 'true' : 'false'}
          data-sheet-fullscreen={String(fullScreenMobile)}
          style={backdropStyle}
        />
        <Dialog.Viewport
          ref={readsKeyboardInset}
          className={sheetViewport(mobile, fullScreenMobile)}
          data-sheet-mobile={mobile ? 'true' : 'false'}
          style={viewportStyle}
        >
          <Dialog.Popup
            ref={setPopup}
            className={cn('gg-sheet-content', sheetContentMotion)}
            aria-modal={interaction.ariaModal}
            initialFocus={focusFrame ? { current: popup } : initialFocus}
            finalFocus={finalFocus}
            {...(titleId ? { 'aria-labelledby': titleId } : {})}
            data-testid={testId}
            data-sheet-mobile={mobile ? 'true' : 'false'}
            data-sheet-fullscreen={fullScreenMobile ? 'true' : 'false'}
            style={mobile ? sheetMobileStyle() : desktopStyle}
          >
            {!titleId && <Dialog.Title className={visuallyHidden}>{ariaLabel ?? t('dialog.label')}</Dialog.Title>}
            <UiPortalContainerProvider zIndex={zIndex}><SheetPopup.Provider value={popup}>{children}</SheetPopup.Provider></UiPortalContainerProvider>
            <Dialog.Close
              className={visuallyHidden}
              aria-label={t('dialog.close')}
              tabIndex={-1}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal> : null}
    </Dialog.Root>
  )
}
