/**
 * Reduced motion makes motion instant; it must not create transitions where none were declared. A 0.01ms
 * `transition-duration` on every element turned every property change into a transition (`transition-property`
 * defaults to `all`), and `visibility` stays `visible` until its transition ends: hiding with `visibility: hidden`
 * (Tailwind `invisible`) was late by a frame or two, the opposite of reduced motion.
 */
import { afterEach, expect, it } from 'vitest';
import { cdp } from 'vitest/browser';
import '@/styles/tokens.css';

type Cdp = { send(method: string, params: object): Promise<unknown> };
const reducedMotion = (value: 'reduce' | '') =>
  (cdp() as unknown as Cdp).send('Emulation.setEmulatedMedia', { features: value ? [{ name: 'prefers-reduced-motion', value }] : [] });

afterEach(async () => { await reducedMotion(''); document.body.replaceChildren(); });

it('under reduced motion, an element hidden with visibility is hidden at once', async () => {
  await reducedMotion('reduce');
  expect(matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);
  const el = document.createElement('div');
  el.textContent = 'suggestion';
  document.body.append(el);
  getComputedStyle(el).visibility;
  el.style.visibility = 'hidden';
  expect(getComputedStyle(el).visibility).toBe('hidden');
});

it('under reduced motion, a declared transition still ends at once', async () => {
  await reducedMotion('reduce');
  const el = document.createElement('div');
  el.style.transition = 'opacity 300ms';
  document.body.append(el);
  getComputedStyle(el).opacity;
  el.style.opacity = '0';
  expect(getComputedStyle(el).opacity).toBe('0');
});
