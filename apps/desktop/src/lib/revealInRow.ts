/** Scrolls `row` sideways just enough to show `node` — only `row` moves. `scrollIntoView` also scrolls every
 *  clipped ancestor, which shoves a whole layout aside (a strip inside a panel mid-slide). */
export function revealInRow(row: HTMLElement, node: HTMLElement) {
  const left = node.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
  const right = left + node.offsetWidth;
  if (left < row.scrollLeft) row.scrollLeft = left;
  else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
}
