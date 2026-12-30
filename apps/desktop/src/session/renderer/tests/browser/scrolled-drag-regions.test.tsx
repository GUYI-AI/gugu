/**
 * Electron counts the app-region of boxes that have scrolled out of their scroll box, so what left a list would keep a hole
 * in the title strip above it. CDP bypasses the native hit test: check the computed regions with real CSS and real scrolls.
 */
import { createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installScrolledDragRegions } from '@/lib/platform/scrolledDragRegions';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import '@/styles/tokens.css';
import '@renderer/index.css';

let harness: ReturnType<typeof createReactHarness>;
let stop: () => void;
beforeEach(() => { harness = createReactHarness(); stop = installScrolledDragRegions(document); });
afterEach(() => { harness.cleanup(); stop(); });

const region = (name: string) => getComputedStyle(document.querySelector(`[data-probe="${name}"]`)!).getPropertyValue('-webkit-app-region');
const probe = (name: string, className: string, ...children: React.ReactNode[]) => h('div', { 'data-probe': name, className }, ...children);
const tall = () => h('div', { style: { height: 600, width: 600, flexShrink: 0 } });
const box = { height: 100, width: 100, overflow: 'auto' } as const;

async function scroll(name: string, top: number) {
  const element = document.querySelector<HTMLElement>(`[data-probe="${name}"]`)!;
  const heard = new Promise((resolve) => element.addEventListener('scroll', resolve, { once: true }));
  element.scrollTop = top;
  await heard;
}

describe('what has scrolled out of a box does not cut into the window drag regions', () => {
  it('a scrolled transcript counts for nothing, and counts again at its top', async () => {
    await renderWithAppProviders(harness, h('div', { className: 'gugu-skin' },
      h('div', { 'data-probe': 'transcript', style: box }, h('button', { 'data-probe': 'control' }, 'copy'), tall())));
    expect(region('control')).toBe('no-drag');
    await scroll('transcript', 200);
    expect([region('control'), region('transcript')]).toEqual(['none', 'none']);
    await scroll('transcript', 0);
    expect(region('control')).toBe('no-drag');
  });

  it('a scrolled box inside a drag region is itself the one hole, so what it holds still takes clicks', async () => {
    await renderWithAppProviders(harness, h('div', { className: 'gugu-skin' },
      h('div', { className: '[-webkit-app-region:drag]' },
        h('div', { 'data-probe': 'list', style: box },
          probe('layer', '[-webkit-app-region:no-drag]', h('button', { 'data-probe': 'row' }, 'chat'), tall())))));
    await scroll('list', 200);
    expect([region('list'), region('layer'), region('row')]).toEqual(['no-drag', 'none', 'none']);
  });

  it('a drag strip pinned to the top of a scrolled page keeps its region and its buttons', async () => {
    await renderWithAppProviders(harness, h('div', { className: 'gugu-skin' },
      h('div', { 'data-probe': 'page', style: box },
        probe('header', 'sticky top-0 [-webkit-app-region:drag]', h('button', { 'data-probe': 'action' }, 'add')), tall())));
    await scroll('page', 200);
    expect([region('header'), region('action')]).toEqual(['drag', 'no-drag']);
  });
});
