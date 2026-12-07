import { afterEach, beforeEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import hostCss from '@/styles/tokens.css?inline';
import sessionCss from '@renderer/index.css?inline';
import bubbleCss from '@/components/chat/messageBubbleChrome.css?inline';
import importCss from '@/components/settings/data-import/data-import.css?inline';
import headCss from '@renderer/features/sidebar/inner-sidebar-head.css?inline';
import '@/lib/focus-modality';
import { restyledElements } from '../../../../../../../tests/support/styleRecalc';

// Controls revealed on hover also show for keyboard focus, never for the focus a mouse click leaves behind: that focus
// outlived the pointer, and the control stayed shown until the next click elsewhere (a group's folder / member ⋯, the
// split view's grip, a saved prompt's actions, the sidebar row's chevron). Real Chromium, the app's real CSS: each case
// clicks a control inside the container, parks the pointer, and reads the revealed thing; then Tabs onto the control.
// The class strings are the ones the components use (Tailwind only generates what the app's sources spell).
const owned: HTMLElement[] = [];
beforeEach(() => {
  for (const css of [hostCss, sessionCss, bubbleCss, importCss, headCss]) {
    const sheet = document.createElement('style');
    sheet.textContent = css;
    document.head.appendChild(sheet);
    owned.push(sheet);
  }
});
afterEach(() => {
  owned.splice(0).forEach((node) => node.remove());
});

function mount(html: string): HTMLElement {
  const host = document.createElement('section');
  host.innerHTML = `<button id="before">before</button>${html}<div id="park" style="position:fixed;right:0;bottom:0;width:80px;height:80px"></div>`;
  document.body.appendChild(host);
  owned.push(host);
  return host;
}

/** Read once the transitions the last input started have finished (the grip fades). */
async function settled(read: () => string): Promise<string> {
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
  return read();
}

/** Click the control, move the pointer off, read; then reach the control by keyboard (Tab from the button before it) and read. */
async function clickThenTab(host: HTMLElement, read: () => string): Promise<{ afterClick: string; afterTab: string }> {
  const control = host.querySelector<HTMLButtonElement>('[data-control]')!;
  await userEvent.click(control);
  expect(document.activeElement, 'the click leaves focus on the control: the state that kept it shown').toBe(control);
  await userEvent.hover(host.querySelector('#park')!);
  const afterClick = await settled(read);
  await userEvent.click(host.querySelector('#before')!);
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(control);
  return { afterClick, afterTab: await settled(read) };
}

const opacityOf = (host: HTMLElement) => () => getComputedStyle(host.querySelector('[data-revealed]')!).opacity;

it.each([
  ['group-row-kbd-focus (sidebar row chevron, folder ⋯, saved-prompt and context rows, password rows)', 'group/row', 'group-row-kbd-focus:opacity-100'],
  ['group-kbd-focus (themes, prompt library, remote ports, tab chip)', 'group', 'group-kbd-focus:opacity-100'],
  ['group-tile-kbd-focus (start page tile corner)', 'group/tile', 'group-tile-kbd-focus:opacity-100'],
  ['group-row-actions-kbd-focus (sidebar pin / archive)', 'group/row-actions', 'group-row-actions-kbd-focus:opacity-100'],
])('%s: hidden after a click, shown for Tab', async (_name, group, variant) => {
  const host = mount(`<div class="${group}"><button data-control>act</button><span data-revealed class="opacity-0 ${variant}">x</span></div>`);
  expect(await clickThenTab(host, opacityOf(host))).toEqual({ afterClick: '0', afterTab: '1' });
});

it('kbd-focus-within (member ⋯, tab close): hidden after a click, shown for Tab', async () => {
  const host = mount('<span data-kbd-scope data-revealed class="opacity-0 kbd-focus-within:opacity-100"><button data-control>act</button></span>');
  expect(await clickThenTab(host, opacityOf(host))).toEqual({ afterClick: '0', afterTab: '1' });
});

it('the split view grip: hidden after clicking a tab, shown when Tab lands in the tab bar', async () => {
  const host = mount('<div class="session-tab-bar" data-kbd-scope><button data-control>tab</button><span data-revealed class="screen-block-grip">⋮⋮</span></div>');
  expect(await clickThenTab(host, opacityOf(host))).toEqual({ afterClick: '0', afterTab: '1' });
});

it("a message's owner label: hidden after clicking a button in the message, shown for Tab", async () => {
  const host = mount(`<div data-kbd-scope><div data-message-bubble-column><div class="msg-sender"><span data-revealed data-message-agent-owner>Ann's agent</span></div>
    <button data-control>quote</button></div></div>`);
  const visibility = () => getComputedStyle(host.querySelector('[data-revealed]')!).visibility;
  expect(await clickThenTab(host, visibility)).toEqual({ afterClick: 'hidden', afterTab: 'visible' });
});

it("the group column head's fill: none after clicking Create agent, drawn for Tab", async () => {
  const host = mount('<div class="gg-inner-head-double"><div class="group/head" data-inner-head style="position:relative;height:40px"><button data-control>Create agent</button></div></div>');
  const fill = () => getComputedStyle(host.querySelector('[data-inner-head]')!, '::before').content;
  expect(await clickThenTab(host, fill)).toEqual({ afterClick: 'none', afterTab: '""' });
});

it("an import row's cancel: hidden after a click in the row, shown for Tab", async () => {
  const host = mount('<div class="gg-import-row" data-cancellable data-kbd-scope><button data-control>row</button><button data-revealed class="gg-import-cancel">Cancel</button></div>');
  expect(await clickThenTab(host, opacityOf(host))).toEqual({ afterClick: '0', afterTab: '1' });
});

// The reveal rules ask `:has()` of containers (message rows, tab bars). A mouse/keyboard switch inside one message must
// re-style that message, not the conversation: 300 messages on the page.
it('a mouse/keyboard switch inside one message re-styles that message, not the list', async () => {
  const row = `<div data-kbd-scope><div data-message-bubble-column><div class="msg-sender"><span data-message-agent-owner>o</span></div><p><span>text</span></p><button>quote</button></div></div>`;
  // The message under test comes first (in view, no scrolling), 299 bystanders after it.
  const host = mount(`<div id="list">${row.repeat(300)}</div>`);
  const quote = host.querySelector<HTMLButtonElement>('#list button')!;
  const owner = quote.parentElement!.querySelector('[data-message-agent-owner]')!;
  const park = host.querySelector('#park')!;
  // positive control for the ruler: an inherited property on the root reaches every element of the 300 messages
  const all = await restyledElements(() => { document.documentElement.style.setProperty('--ruler-control', '1'); });
  document.documentElement.style.removeProperty('--ruler-control');
  expect(all).toBeGreaterThanOrEqual(300 * 7);
  await userEvent.click(quote);
  await userEvent.hover(park);
  expect(getComputedStyle(owner).visibility).toBe('hidden');
  // Enter: a navigation key for the modality that neither moves focus nor scrolls the 300-message page (ArrowDown did,
  // and the trace around it then never completed).
  const toKeyboard = await restyledElements(() => userEvent.keyboard('{Enter}'));
  expect(getComputedStyle(owner).visibility, 'positive control: the keyboard switch did reveal the label').toBe('visible');
  // The click also hovers the message (that re-style is counted too); then the pointer leaves.
  const toPointer = await restyledElements(() => userEvent.click(quote));
  await userEvent.hover(park);
  expect(getComputedStyle(owner).visibility).toBe('hidden');
  expect(toKeyboard).toBeLessThan(50);
  expect(toPointer).toBeLessThan(50);
});
