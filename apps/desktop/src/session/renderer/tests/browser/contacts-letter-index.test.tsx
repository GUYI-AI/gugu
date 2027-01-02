import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { DirectoryLetters } from '@/components/contacts/DirectoryLetters';
import '@/i18n/registerContactsCatalog';
import '@/styles/tokens.css';
import '@/mobile/partners/partners.css';
import '@/styles/desktop-shell.css';
import '@renderer/index.css';

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => harness?.cleanup());

async function directory(items: string[], mobile = false) {
  harness = createReactHarness();
  await harness.render(<div data-contacts-body="" data-directory-scroll="" style={{ width: 620, height: 320, overflowY: 'auto' }}>
    <DirectoryLetters items={items} name={name => name} pinned={name => name === 'Pinned'} mobile={mobile}
      render={name => <div key={name} style={{ height: 58 }}>{name}</div>} />
  </div>);
  const pane = harness.container.querySelector<HTMLElement>('[data-contacts-body]')!;
  const buttons = [...pane.querySelectorAll<HTMLButtonElement>('[role="group"] button')];
  const current = () => pane.querySelector('[aria-current="location"]')?.textContent;
  const pick = (letter: string) => act(() => { buttons.find(button => button.textContent === letter)!.click(); });
  return { pane, current, pick, buttons };
}

it('keeps useful initials only and highlights a short-list selection without moving the pane', async () => {
  const { pane, current, pick, buttons } = await directory(['Pinned', 'Central', '事务', '9']);
  expect(buttons.map(b => b.textContent)).toEqual(['C', 'S', '#']);
  await pick('S');
  await until('short list selection', () => current() === 'S');
  expect(pane.scrollTop).toBe(0);
  expect(buttons[1].getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
});

it('tracks manual scrolling and distinguishes the last two targets at the same scroll limit', async () => {
  const names = ['C', 'G', 'L', 'R'].flatMap(l => Array.from({ length: 6 }, (_, i) => l + i));
  const { pane, current, pick } = await directory([...names, 'S', 'Y']);
  const section = (key: string) => pane.querySelector<HTMLElement>(`[data-directory-section="${key}"]`)!;
  await pick('G');
  await until('reach G', () => current() === 'G' && pane.scrollTop > 0);
  await act(async () => {
    const moved = new Promise<void>(resolve => pane.addEventListener('scroll', () => resolve(), { once: true }));
    pane.scrollTop += section('L').getBoundingClientRect().top - pane.getBoundingClientRect().top;
    await moved;
  });
  await until('manual scroll moves the marker to L', () => current() === 'L');
  await pick('Y');
  await until('jump to last section', () => current() === 'Y');
  const end = pane.scrollTop;
  await pick('S');
  await until('penultimate letter keeps its own marker', () => current() === 'S');
  expect(pane.scrollTop).toBe(end);
  expect(section('G').querySelector('.gg-c-grid')!.getBoundingClientRect().right)
    .toBeLessThan(pane.querySelector('[role="group"]')!.getBoundingClientRect().left);
});

it('lays phone sections out like the desktop without sizing the pane for its rail', async () => {
  const { pane, buttons } = await directory(['Dong', 'Dana', 'Group'], true);
  expect(buttons.map(b => b.textContent)).toEqual(['D', 'G']);
  expect(pane.querySelector('[data-desktop-directory]')).toBeNull();
  expect(getComputedStyle(pane.querySelector('[data-directory-section]')!).display).toBe('grid');
});

it('pins phone rows in the initials column and uses a neutral current marker', async () => {
  const { pane } = await directory(['Pinned', 'Central'], true);
  pane.classList.add('gg-partners');
  const pin = pane.querySelector('[data-pinned-mark]')!;
  expect(pin).not.toBeNull();
  expect(pane.querySelector('[data-pinned] .gg-section-label')).toBeNull();
  const first = pane.querySelector('[data-directory-section="C"] .gg-c-grid')!;
  const pinned = pane.querySelector('.gg-directory-pinned-row > :last-child')!;
  expect(pinned.getBoundingClientRect().left).toBeCloseTo(first.getBoundingClientRect().left, 0);
  const marker = pane.querySelector('[aria-current="location"]')!;
  expect(getComputedStyle(marker).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
});
