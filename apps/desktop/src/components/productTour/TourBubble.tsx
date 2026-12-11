import '../../i18n/registerProductTourCatalog'
import './product-tour.css'
import { useId, type ComponentProps, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/Button'
import { Popover } from '../ui/Popover'

type PositionerProps = ComponentProps<typeof Popover.Positioner>
type PopupProps = ComponentProps<typeof Popover.Popup>

/**
 * The feature tour's card (onboarding spec 2.1): a solid card with an arrow at its anchor, 「n / N」, a title and a line,
 * then 结束引导 on the left and 上一步 / 下一步 (完成 on the last step) on the right. Presentational only: the tour
 * (ProductTour) and the sidebar's intro (sidebar-one-list-chrome) each own their steps, keys, focus and shade, and draw
 * this one card (❌ a second look for a second walkthrough).
 *
 * `onPrevious` absent = no 上一步; `extra` goes between 上一步 and the primary button. `onNext` absent = no primary button:
 * the step moves on when its target is used (群引导's 建群 steps), and its only button is 结束引导, on every step.
 * One step alone has no 「1 / 1」. The secondary action exits the entire guide, not the current step.
 */
export function TourBubble({
  anchor, anchorRect, side, align, sideOffset, alignOffset, collisionPadding, positionerClassName,
  popupRef, initialFocus, finalFocus, onOpenChange, testId, buttonTestIdPrefix,
  current, total, title, body, error, onSkip, onPrevious, onNext, extra, chapter, continueAfterLast, note, primaryLabel,
}: {
  anchor: PositionerProps['anchor']
  /** Use the whole highlighted area when the step points at several controls. */
  anchorRect?: DOMRect
  side: PositionerProps['side']
  align: PositionerProps['align']
  sideOffset?: PositionerProps['sideOffset']
  alignOffset?: PositionerProps['alignOffset']
  collisionPadding?: PositionerProps['collisionPadding']
  positionerClassName?: string
  popupRef?: Ref<HTMLDivElement>
  initialFocus?: PopupProps['initialFocus']
  finalFocus?: PopupProps['finalFocus']
  onOpenChange?: ComponentProps<typeof Popover.Root>['onOpenChange']
  testId: string
  /** `<prefix>-skip`, `<prefix>-previous`, `<prefix>-next`. */
  buttonTestIdPrefix: string
  /** 1-based. */
  current: number
  total: number
  note?: ReactNode
  primaryLabel?: ReactNode
  chapter?: string
  continueAfterLast?: boolean
  title: ReactNode
  body: ReactNode
  error?: string | null
  onSkip: () => void
  onPrevious?: () => void
  onNext?: () => void
  extra?: ReactNode
}) {
  const { t } = useTranslation('productTour')
  const id = useId()
  const last = current === total && !continueAfterLast
  const reference = anchorRect
    ? { contextElement: anchor instanceof Element ? anchor : undefined, getBoundingClientRect: () => anchorRect }
    : anchor
  return (
    <Popover.Root open modal={false} onOpenChange={onOpenChange}>
      <Popover.Portal>
        {/* 12px corners + the rotated 12px arrow's overhang: stay on the straight edge. */}
        <Popover.Positioner anchor={reference} side={side} align={align} alignOffset={alignOffset} sideOffset={sideOffset} collisionPadding={collisionPadding}
          arrowPadding={16} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'start' }} className={positionerClassName}>
          <Popover.Popup ref={popupRef} className="product-tour-bubble" role="dialog" aria-labelledby={`${id}title`} aria-describedby={total > 1 ? `${id}progress` : undefined} initialFocus={initialFocus} finalFocus={finalFocus} data-testid={testId}>
            <Popover.Arrow className="product-tour-arrow" />
            {total > 1 && <div className="product-tour-kicker" id={`${id}progress`} aria-label={chapter ? `${chapter} ${t('stepAria', { current, total })}` : t('stepAria', { current, total })}>
              {chapter && `${chapter} `}{t('stepProgress', { current, total })}
            </div>}
            <h2 id={`${id}title`}>{title}</h2>
            <p>{body}</p>
            {note && <p role="status" className="product-tour-note">{note}</p>}
            {error && <p role="alert" className="product-tour-error">{error}</p>}
            <footer className="product-tour-actions">
              {last && onNext && !chapter ? <span /> : <Button variant="ghost" size="sm" onClick={onSkip} data-testid={`${buttonTestIdPrefix}-skip`}>{t('group.endGuide')}</Button>}
              <div>
                {onPrevious && <Button variant="ghost" size="sm" onClick={onPrevious} data-testid={`${buttonTestIdPrefix}-previous`}>{t('previous')}</Button>}
                {extra}
                {onNext && <Button variant="primary" size="sm" data-primary onClick={onNext} data-testid={`${buttonTestIdPrefix}-next`}>{primaryLabel ?? (last ? t('done') : t('next'))}</Button>}
              </div>
            </footer>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
