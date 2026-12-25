// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CapsuleHalo } from './capsule-halo';

let onScreen: (visible: boolean) => void;
let reducedMotion = false;
let root: Root | null = null;

const leave = () => { act(() => root?.unmount()); root = null; };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  localStorage.clear();
  reducedMotion = false;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { onScreen = (isIntersecting) => callback([{ isIntersecting }]); }
    observe() {}
    disconnect() { onScreen = () => {}; }
  });
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
  Element.prototype.animate = vi.fn(() => ({})) as never;
});
afterEach(() => { leave(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const capsule = () => {
  const view = document.createElement('div');
  root = createRoot(view);
  act(() => root!.render(<div role="button"><CapsuleHalo /></div>));
  const rings = () => view.querySelectorAll('[data-halo]').length;
  return { rings, press: () => view.querySelector<HTMLElement>('[role="button"]')!.click() };
};

it('runs a second after the conversation is entered, then every 20 seconds, and only while it is on screen', () => {
  const { rings } = capsule();
  onScreen(true);
  vi.advanceTimersByTime(999);
  expect(rings()).toBe(0);
  vi.advanceTimersByTime(1);
  expect(rings()).toBe(2);
  onScreen(false);
  expect(rings()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(rings()).toBe(0);
  onScreen(true);
  vi.advanceTimersByTime(21_000);
  expect(Element.prototype.animate).toHaveBeenCalledTimes(6);
});

it('never runs again on this device once a capsule was pressed, the other ones included', () => {
  const first = capsule();
  onScreen(true);
  vi.advanceTimersByTime(1000);
  first.press();
  expect(first.rings()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(first.rings()).toBe(0);
  leave();
  const later = capsule();
  onScreen(true);
  vi.advanceTimersByTime(60_000);
  expect(later.rings()).toBe(0);
});

it('stays still when the system asks for reduced motion', () => {
  reducedMotion = true;
  const { rings } = capsule();
  onScreen(true);
  vi.advanceTimersByTime(60_000);
  expect(rings()).toBe(0);
});
