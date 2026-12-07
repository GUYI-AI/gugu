import { isDom } from '@shared/dom-realm'
/**
 * A pane is made current by input inside it on screen. React passes input up the tree that draws it, so what a pane
 * draws elsewhere (a composer the full view floats over the page beside it) would otherwise claim it. Opening a page
 * keeps the pane being used current, including when the opener receives keyboard focus.
 */
export function makesPaneCurrent({ target, currentTarget }: { target: EventTarget | null; currentTarget: EventTarget }): boolean {
  if (!isDom(target, 'Node') || !isDom(currentTarget, 'Node') || !currentTarget.contains(target)) return false;
  return !(isDom(target, 'Element') && target.closest('[data-pane-opener]'));
}
