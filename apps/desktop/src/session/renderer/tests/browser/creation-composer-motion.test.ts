import { expect, it } from 'vitest';
import { bindCreationTitle, rememberCreationComposer, dockCreatedComposer } from '@renderer/features/sessions/creation-composer-motion';

it('moves only the just-created composer, expanding from the creation card without overshoot', () => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:143px;top:40px;width:610px;display:flex;flex-direction:column';
  const bar = document.createElement('div');
  bar.dataset.slot = 'composer-bar';
  bar.style.cssText = 'height:62px;border-radius:18px';
  const controls = document.createElement('div');
  controls.dataset.slot = 'composer-actions-end';
  controls.style.cssText = 'width:32px;height:32px;margin-left:auto';
  bar.append(controls);
  host.append(bar);
  document.body.append(host);
  try {
    rememberCreationComposer('new', host);
    host.style.cssText = 'position:fixed;left:0;top:400px;width:896px;display:flex;flex-direction:column';
    bar.style.height = '48px';
    bar.style.borderRadius = '24px';
    dockCreatedComposer('other', host);
    expect(bar.getAnimations()).toHaveLength(0);
    dockCreatedComposer('new', host);
    dockCreatedComposer('new', host);
    expect(bar.getAnimations()).toHaveLength(1);
    const motion = bar.getAnimations()[0];
    expect(motion.effect!.getTiming().duration).toBe(900);
    motion.pause();
    motion.currentTime = 0;
    expect(bar.getBoundingClientRect().top).toBeCloseTo(40);
    expect(bar.getBoundingClientRect().width).toBeCloseTo(610);
    expect(bar.getBoundingClientRect().height).toBeCloseTo(62);
    for (const part of bar.getAnimations({ subtree: true })) {
      part.pause();
      part.currentTime = 450;
    }
    expect(bar.getBoundingClientRect().height).toBeCloseTo(62 - 14 * motion.effect!.getComputedTiming().progress!);
    expect(bar.offsetWidth).toBe(896);
    expect(Math.abs(controls.getBoundingClientRect().width - 32)).toBeLessThan(0.02);
    expect(bar.getBoundingClientRect().top).toBeGreaterThan(220);
    expect(bar.getBoundingClientRect().top).toBeLessThan(400);
    for (const part of bar.getAnimations({ subtree: true })) part.finish();
    expect(bar.getBoundingClientRect().top).toBe(400);
    expect(bar.getBoundingClientRect().height).toBe(48);
    expect(bar.getBoundingClientRect().width).toBe(896);
    expect(controls.getBoundingClientRect().width).toBe(32);
  } finally {
    host.remove();
  }
});

it.each(['finish', 'unmount'])('clears the moving title outside the clipped header on %s', async exit => {
  const page = document.createElement('section');
  page.innerHTML = `
    <div class="agent-creation-name"><input value="暮禾" style="position:fixed;top:240px;font-size:24px"></div>
    <div style="position:fixed;inset:0 0 auto;height:56px;overflow:hidden">
      <button style="position:absolute;top:12px;font-size:14px"><span class="truncate">暮禾</span></button>
    </div>
    <div data-slot="composer-bar" style="position:fixed;top:320px;height:48px;width:400px;border-radius:24px"></div>`;
  document.body.append(page);
  const title = page.querySelector('button')!;
  const bar = page.querySelector<HTMLElement>('[data-slot="composer-bar"]')!;
  const label = title.firstElementChild!;
  const final = label.getBoundingClientRect();
  try {
    rememberCreationComposer('fresh', page);
    expect(bindCreationTitle('other', title)).toBeUndefined();
    bindCreationTitle('fresh', title);
    bar.style.top = '520px';
    const dispose = dockCreatedComposer('fresh', page);
    const card = bar.getAnimations()[0];
    const moving = document.querySelector<HTMLElement>('[data-creation-title]')!;
    const travel = moving.getAnimations()[0];
    expect(getComputedStyle(label).opacity).toBe('0');
    travel.pause();
    travel.currentTime = 0;
    const start = moving.getBoundingClientRect();
    const source = page.querySelector('input')!.getBoundingClientRect();
    expect(start.top + start.height / 2).toBeCloseTo(source.top + source.height / 2, 0);
    expect(start.width / final.width).toBeCloseTo(24 / 14);
    for (const animation of [card, travel]) {
      animation.pause();
      animation.currentTime = 450;
    }
    expect(travel.effect!.getComputedTiming().progress).toBe(card.effect!.getComputedTiming().progress);
    const mid = moving.getBoundingClientRect();
    expect(mid.top).toBeLessThan(240);
    expect(mid.top).toBeGreaterThan(56);
    moving.style.pointerEvents = 'auto';
    expect(document.elementFromPoint(mid.left + mid.width / 2, mid.top + mid.height / 2)).toBe(moving);
    expect(bar.getBoundingClientRect().top).toBeGreaterThan(320);
    travel.currentTime = 899;
    const last = moving.getBoundingClientRect();
    expect(last.top).toBeCloseTo(final.top, 2);
    expect(last.left).toBeCloseTo(final.left, 2);
    expect(last.width).toBeCloseTo(final.width, 2);
    if (exit === 'unmount') {
      bar.remove();
      dispose!();
    } else {
      await new Promise<void>(resolve => {
        card.addEventListener('finish', () => resolve(), { once: true });
        card.finish();
      });
    }
    expect(moving.isConnected).toBe(false);
    expect(getComputedStyle(label).opacity).toBe('1');
    expect(label.getBoundingClientRect().toJSON()).toEqual(final.toJSON());
    expect(title.getAnimations()).toHaveLength(0);
    expect(getComputedStyle(title).opacity).toBe('1');
  } finally {
    page.remove();
  }
});
