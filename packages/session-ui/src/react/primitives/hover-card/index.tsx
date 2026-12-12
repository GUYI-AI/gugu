/**
 * Hover-card primitives for row-level detail panels.
 *
 * Provides a delay-based open/close controller (`useHoverCard`) and a
 * `HoverCard` component that renders a Popover-anchored detail panel beside a
 * list. Designed to compose with `ComboboxPopover` (or any list-based UI) so
 * that hovering a row shows a detail card while keeping the parent popup open.
 *
 * Key behaviors:
 *  - Open after OPEN_DELAY_MS on first hover; while warm, hovering another row
 *    swaps content instantly with no re-open delay.
 *  - Moving the pointer onto the card itself cancels the close timer so links
 *    and interactive controls inside the card stay reachable.
 *  - Interactions with nested portals spawned by the card (e.g. inner selects)
 *    do not dismiss the card or the parent popup.
 */

import type { PopoverRootChangeEventDetails } from '@base-ui/react/popover';
import { Popover } from '@session-ui/react/primitives/popover';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { hoverCardDefault } from './hover-card.css';

// ── Constants ─────────────────────────────────────────────────────────────────

const OPEN_DELAY_MS = 500;
const CLOSE_DELAY_MS = 200;
const HOVER_CARD_ATTR = 'data-hover-card';

// ── Helper ────────────────────────────────────────────────────────────────────

/**
 * Returns true when `event` originates inside a `[data-hover-card]` element or
 * inside a portaled popup spawned from one (e.g. an inner Select that renders
 * to document.body), but NOT inside `ownPopup` — that is the parent list's own
 * popup element, which should never be attributed to the hover card.
 */
export function isEventInsideInteractiveLayer(
  event: Event | null | undefined,
  ownPopup: HTMLElement | null
): boolean {
  if (!event) return false;
  const targets: Element[] = [];
  if (event.target instanceof Element) targets.push(event.target);
  const related = (event as FocusEvent).relatedTarget;
  if (related instanceof Element) targets.push(related);
  return targets.some((el) => {
    if (el.closest(`[${HOVER_CARD_ATTR}]`)) return true;
    const popup = el.closest(
      '[data-slot="popover-content"],[data-slot="combobox-content"],[data-slot="dropdown-menu-content"]'
    );
    return popup !== null && popup !== ownPopup;
  });
}

// ── Controller ────────────────────────────────────────────────────────────────

export interface HoverCardRowProps {
  onMouseEnter: (event: React.MouseEvent<HTMLElement>) => void;
  onMouseLeave: (event: React.MouseEvent<HTMLElement>) => void;
  onMouseMove?: (event: React.MouseEvent<HTMLElement>) => void;
}

/** What the card shows: whether it is open, for which row, and the element it sits beside. */
export interface HoverCardState {
  open: boolean;
  activeKey: string | null;
  anchor: HTMLElement | null;
}

/**
 * The controller's functions never change and it holds no React state: hovering from row to row re-renders only what
 * reads the card's state through `useHoverCardState` (the card itself), not the list that owns the controller.
 */
export interface HoverCardController {
  subscribe: (listener: () => void) => () => void;
  getState: () => HoverCardState;
  getRowHoverProps: (key: string, onActivate?: (element: HTMLElement) => void) => HoverCardRowProps;
  popupRef: React.RefCallback<HTMLElement>;
  popupHoverProps: HoverCardRowProps;
  handleOpenChange: (open: boolean) => void;
  close: () => void;
  /** Closes the card because `list` is scrolling its row; the row under the pointer opens it again once the scroll ends. */
  closeForScroll: (list: EventTarget) => void;
  show: (key: string, anchor?: HTMLElement) => void;
}

export function useHoverCardState(controller: HoverCardController): HoverCardState {
  return useSyncExternalStore(controller.subscribe, controller.getState);
}

/** Returns true while the user is actively engaged inside the hover card. */
function isHoverCardEngaged(card: HTMLElement | null): boolean {
  if (!card) return false;
  const document = card.ownerDocument;
  const expanded = card.querySelector('[aria-expanded="true"]');
  const controls = expanded?.getAttribute('aria-controls');
  const childPopup = controls && document.getElementById(controls);
  if (childPopup && (childPopup.matches(':hover') || childPopup.contains(document.activeElement))) return true;
  if (expanded && !controls) return true;
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    card.contains(active) &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
  );
}

/**
 * Hover-card timing controller.
 *
 * Tracks which list row (by `key`) should show a detail card, with debounced
 * open and close delays so the card doesn't flicker on quick mouse moves.
 */
export function useHoverCard({
  openDelay = OPEN_DELAY_MS, closeDelay = CLOSE_DELAY_MS, safeTriangle = false, delaySwitch = false,
}: { openDelay?: number; closeDelay?: number; safeTriangle?: boolean; delaySwitch?: boolean } = {}): HoverCardController {
  const [store] = useState(() => {
    const listeners = new Set<() => void>();
    let state: HoverCardState = { open: false, activeKey: null, anchor: null };
    return {
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getState: () => state,
      set: (next: Partial<HoverCardState>) => {
        if (Object.entries(next).every(([key, value]) => state[key as keyof HoverCardState] === value)) return;
        state = { ...state, ...next };
        listeners.forEach(listener => listener());
      },
    };
  });
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const popup = useRef<HTMLElement | null>(null);
  const popupRef = useCallback((element: HTMLElement | null) => { popup.current = element; }, []);
  const rowPointer = useRef<{ key: string; x: number; y: number } | null>(null);
  const aim = useRef<{ horizontal: boolean; start: number; cross: number; edge: number; min: number; max: number; until: number } | null>(null);
  const deferred = useRef<number | null>(null);
  const pointerRow = useRef<(() => void) | null>(null);
  const scrollWait = useRef<object | null>(null);
  const clearAim = useCallback(() => {
    aim.current = null;
    if (deferred.current !== null) window.clearTimeout(deferred.current);
    deferred.current = null;
  }, []);

  const setOpenState = useCallback((next: boolean) => store.set({ open: next }), [store]);

  const clearOpenTimer = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearOpenTimer();
      clearCloseTimer();
      clearAim();
    },
    [clearOpenTimer, clearCloseTimer, clearAim]
  );

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      if (popup.current?.matches(':hover') || isHoverCardEngaged(popup.current)) return;
      setOpenState(false);
    }, closeDelay);
  }, [clearCloseTimer, closeDelay, setOpenState]);

  const handleRowEnter = useCallback(
    (key: string, activate: () => void) => {
      clearCloseTimer();
      if (store.getState().open && (!delaySwitch || key === store.getState().activeKey)) {
        activate();
        return;
      }
      if (openTimer.current === null) {
        openTimer.current = window.setTimeout(() => {
          openTimer.current = null;
          activate();
          setOpenState(true);
        }, openDelay);
      }
    },
    [store, clearCloseTimer, delaySwitch, openDelay, setOpenState]
  );

  const getRowHoverProps = useCallback(
    (key: string, onActivate?: (element: HTMLElement) => void): HoverCardRowProps => {
      const enter = (event: React.MouseEvent<HTMLElement>) => {
        const element = event.currentTarget;
        const { clientX: x, clientY: y } = event;
        const activate = () => {
          store.set({ activeKey: key, anchor: element });
          onActivate?.(element);
        };
        const enterRow = () => {
          rowPointer.current = { key, x, y };
          clearAim();
          handleRowEnter(key, activate);
        };
        pointerRow.current = enterRow;
        if (scrollWait.current) return;
        const triangle = aim.current;
        if (triangle && Date.now() < triangle.until) {
          const coordinate = triangle.horizontal ? x : y;
          const cross = triangle.horizontal ? y : x;
          const ratio = (coordinate - triangle.start) / (triangle.edge - triangle.start);
          const lower = triangle.cross + (triangle.min - triangle.cross) * ratio;
          const upper = triangle.cross + (triangle.max - triangle.cross) * ratio;
          if (ratio > 0 && ratio <= 1 && cross >= lower && cross <= upper) {
            if (deferred.current !== null) window.clearTimeout(deferred.current);
            deferred.current = window.setTimeout(enterRow, triangle.until - Date.now());
            clearCloseTimer();
            return;
          }
        }
        enterRow();
      };
      return {
        onMouseEnter: enter,
        onMouseMove: (event) => {
          if (deferred.current !== null) enter(event);
          else rowPointer.current = { key, x: event.clientX, y: event.clientY };
        },
        onMouseLeave: () => {
          pointerRow.current = null;
          clearOpenTimer();
          if (deferred.current !== null) { window.clearTimeout(deferred.current); deferred.current = null; }
          const point = rowPointer.current;
          const { open, activeKey } = store.getState();
          if (safeTriangle && open && activeKey === key && point?.key === key && popup.current) {
            const box = popup.current.getBoundingClientRect();
            const side = popup.current.dataset.side;
            const horizontal = side !== 'bottom' && side !== 'top';
            const start = horizontal ? point.x : point.y;
            const cross = horizontal ? point.y : point.x;
            const from = horizontal ? box.left : box.top;
            const to = horizontal ? box.right : box.bottom;
            // Mouseleave reports the new coordinates, which can already be over a neighboring row.
            aim.current = { horizontal, start, cross, edge: start <= from ? from : to,
              min: (horizontal ? box.top : box.left) - 4, max: (horizontal ? box.bottom : box.right) + 4,
              until: Date.now() + closeDelay };
          }
          scheduleClose();
        },
      };
    },
    [store, clearAim, clearCloseTimer, clearOpenTimer, closeDelay, handleRowEnter, safeTriangle, scheduleClose],
  );

  const popupHoverProps: HoverCardRowProps = useMemo(() => ({
    onMouseEnter: () => { clearAim(); clearCloseTimer(); },
    onMouseLeave: scheduleClose,
  }), [clearAim, clearCloseTimer, scheduleClose]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        clearAim();
        clearOpenTimer();
        clearCloseTimer();
      }
      setOpenState(next);
    },
    [clearOpenTimer, clearCloseTimer, clearAim, setOpenState]
  );

  const close = useCallback(() => {
    scrollWait.current = null;
    clearAim();
    clearOpenTimer();
    clearCloseTimer();
    setOpenState(false);
  }, [clearOpenTimer, clearCloseTimer, clearAim, setOpenState]);

  const closeForScroll = useCallback((list: EventTarget) => {
    close();
    const wait = {};
    scrollWait.current = wait;
    list.addEventListener('scrollend', () => {
      if (scrollWait.current !== wait) return;
      scrollWait.current = null;
      pointerRow.current?.();
    }, { once: true });
  }, [close]);

  const show = useCallback((key: string, anchor?: HTMLElement) => {
    clearAim();
    clearOpenTimer();
    clearCloseTimer();
    store.set({ activeKey: key, anchor: anchor ?? store.getState().anchor, open: true });
  }, [store, clearAim, clearCloseTimer, clearOpenTimer]);
  return useMemo(() => ({ subscribe: store.subscribe, getState: store.getState, getRowHoverProps, popupHoverProps, popupRef,
    handleOpenChange, close, closeForScroll, show }),
  [store, getRowHoverProps, popupHoverProps, popupRef, handleOpenChange, close, closeForScroll, show]);
}

// ── Component ─────────────────────────────────────────────────────────────────

/**
 * Focus goes back on close only if it was in the card (or fell to the body with it). A card the pointer or a scroll
 * closed never had focus, and asking base-ui to return it anyway makes it scan the page's tabbable elements for
 * visibility on every close.
 */
function returnFocusFromCard(document: Document): boolean {
  const active = document.activeElement;
  return !active || active === active.ownerDocument.body || active.closest(`[${HOVER_CARD_ATTR}]`) !== null;
}

export interface HoverCardProps {
  /** Popover anchor — the element the card is positioned relative to. Default: the row the card is shown for. */
  anchor?: HTMLElement | null;
  /** The parent list's own popup element, used to exclude it from
   * `isEventInsideInteractiveLayer` checks so the card doesn't eat the list's
   * own dismissal events. A card that has one stays mounted, hidden, while that popup is up: inserting and removing
   * it beside the popup flips the popup's `:last-child`, and the browser restyles the whole list for it. */
  ownPopup?: HTMLElement | null;
  controller: HoverCardController;
  /** A function reads the card's state here, so a row change re-renders only the card. Nothing to show: no card. */
  children: React.ReactNode | ((state: HoverCardState) => React.ReactNode);
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  collisionAvoidance?: React.ComponentProps<typeof Popover.Content>['collisionAvoidance'];
  sideOffset?: React.ComponentProps<typeof Popover.Content>['sideOffset'];
  className?: string;
  id?: string;
  initialFocus?: React.ComponentProps<typeof Popover.Content>['initialFocus'];
}

/**
 * A shared detail card anchored beside a list popup.
 *
 * Wraps `PopoverContent` and applies `data-hover-card` so that
 * `isEventInsideInteractiveLayer` can detect focus/click events inside it.
 * Cancels its own close when interactions occur inside nested portals (e.g.
 * inner selects), and forwards `popupHoverProps` to maintain the keep-open
 * timing while the pointer is on the card.
 */
export function HoverCard({
  anchor: anchorProp,
  ownPopup,
  controller,
  children,
  side = 'right',
  align = 'start',
  collisionAvoidance,
  sideOffset = 8,
  className,
  id,
  initialFocus = false,
}: HoverCardProps) {
  const { popupHoverProps, handleOpenChange, closeForScroll } = controller;
  const state = useHoverCardState(controller);
  const { open } = state;
  const anchor = anchorProp === undefined ? state.anchor : anchorProp;

  // The row the card is open beside stays marked while the pointer is in the card, as a menu's submenu row
  // (`data-popup-open`, the attribute Base UI puts on an open trigger).
  useEffect(() => {
    if (!open || !anchor) return;
    anchor.setAttribute('data-popup-open', '');
    return () => anchor.removeAttribute('data-popup-open');
  }, [open, anchor]);

  // A scroll that moves the anchor row would drag the card along with it, even past the list's edge.
  // Close instead; the row under the pointer opens its own card once the scroll ends.
  useEffect(() => {
    if (!open || !anchor) return;
    const document = anchor.ownerDocument;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) closeForScroll(event.target);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [open, anchor, closeForScroll]);

  const onOpenChange = useCallback(
    (next: boolean, eventDetails: PopoverRootChangeEventDetails) => {
      // Focus and presses inside the card keep it open; Escape there still closes it.
      if (!next && eventDetails.reason !== 'escape-key' && isEventInsideInteractiveLayer(eventDetails.event, ownPopup ?? null)) {
        eventDetails.cancel();
        return;
      }
      handleOpenChange(next);
    },
    [ownPopup, handleOpenChange]
  );

  const content = typeof children === 'function' ? children(state) : children;
  if (!anchor || content == null || content === false) return null;

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Content
        {...{ [HOVER_CARD_ATTR]: '' }}
        id={id}
        ref={controller.popupRef}
        initialFocus={initialFocus}
        finalFocus={() => returnFocusFromCard(anchor.ownerDocument)}
        anchor={anchor}
        side={side}
        align={align}
        collisionAvoidance={collisionAvoidance}
        keepMounted={ownPopup != null}
        sideOffset={sideOffset}
        className={className ?? hoverCardDefault}
        onMouseEnter={popupHoverProps.onMouseEnter}
        onMouseLeave={popupHoverProps.onMouseLeave}
      >
        {content}
      </Popover.Content>
    </Popover.Root>
  );
}
