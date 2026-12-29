import { afterEach, expect, it } from 'vitest';
import '@/styles/tokens.css';

// A list row draws the pointer (`.gg-list-row`, tokens.css); a row that is not itself an entry (its button is, or it opens
// nothing) says so with `data-static`. A Tailwind `cursor-default` on such a row lost to the unlayered row rule and the row
// kept its pointer (an App's places, the read-receipt and member rows with nothing to open).
const rows: HTMLElement[] = [];
afterEach(() => { for (const row of rows.splice(0)) row.remove(); });
function row(attributes: Record<string, string>): HTMLElement {
  const element = document.createElement('div');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.append(element);
  rows.push(element);
  return element;
}

it('gives an entry row the pointer and a static row the default cursor', () => {
  expect(getComputedStyle(row({ class: 'gg-list-row gg-row' })).cursor).toBe('pointer');
  expect(getComputedStyle(row({ class: 'gg-list-row gg-row', 'data-static': '' })).cursor).toBe('default');
  // The control: the utility alone does not reach a list row.
  expect(getComputedStyle(row({ class: 'gg-list-row cursor-default' })).cursor).toBe('pointer');
});
