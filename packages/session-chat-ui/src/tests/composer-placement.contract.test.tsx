import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import { afterEach, describe, expect, it } from 'vitest';
import { until } from '../../../../tests/support/awaitCondition';

const teardown: Array<() => void> = [];

afterEach(() => {
  while (teardown.length) teardown.pop()?.();
});

function mount(composer: 'slot' | 'none', composerPlacement: 'center' | 'bottom-with-hero' = 'center') {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:640px;height:600px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, composer, composerPlacement });
  teardown.push(() => {
    view.dispose();
    state.dispose();
    context.dispose();
    host.remove();
  });
  return { view, host };
}

describe('composer placement on a mounted transcript', () => {
  it('keeps an empty agent docked through history loading and its first turn', async () => {
    const { view, host } = mount('slot', 'bottom-with-hero');
    await until('composer mounted', () => !!view.composerSlot && !!view.heroSlot);
    const slot = view.composerSlot!;
    const input = document.createElement('input');
    input.style.cssText = 'display:block;height:110px;width:100%';
    slot.append(input);
    const welcome = document.createElement('div');
    welcome.style.height = '120px';
    view.heroSlot!.append(welcome);
    const gap = () => host.getBoundingClientRect().bottom - input.getBoundingClientRect().bottom;
    expect(gap()).toBe(8);
    expect(welcome.getBoundingClientRect().bottom).toBeLessThan(input.getBoundingClientRect().top);
    for (const placement of ['bottom', 'bottom-with-hero', 'bottom'] as const) {
      view.setComposerPlacement(placement);
      expect(gap()).toBe(8);
      await new Promise(requestAnimationFrame);
      expect(gap()).toBe(8);
    }
  });

  it('moves the existing slot between placements and reserves height only at the bottom', async () => {
    const { view, host } = mount('slot');
    await until('composer slot mounts', () => view.composerSlot !== null);
    const slot = view.composerSlot;
    const scroller = host.querySelector<HTMLElement>('[data-chat-scroll]');
    if (!slot || !scroller) throw new Error('Expected a composer slot and a transcript scroller');
    const placement = () => host.querySelector('[data-chat-composer-placement]')?.getAttribute('data-chat-composer-placement');
    const reserved = () => scroller.style.getPropertyValue('--chat-composer-slot-h');
    const input = document.createElement('input');
    input.value = 'draft';
    input.style.height = '100px';
    slot.append(input);
    input.focus();
    input.setSelectionRange(1, 3);

    expect(placement()).toBe('center');
    await until('centered composer clears the reserve', reserved, (value) => value === '0px');
    view.setComposerPlacement('bottom');
    await until('bottom composer uses its border box', () => placement() === 'bottom'
      && reserved() === `${slot.getBoundingClientRect().height}px` && slot.getBoundingClientRect().height >= 108);
    expect(view.composerSlot).toBe(slot);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);

    view.setComposerPlacement('center');
    await until('centered composer releases its reserve again', () => placement() === 'center' && reserved() === '0px');
    expect(view.composerSlot).toBe(slot);
    expect(slot.firstChild).toBe(input);
    expect(input.value).toBe('draft');
  });

  it('keeps host-owned padding when placement is changed without a slot', async () => {
    const { view, host } = mount('none');
    const height = () => host.querySelector<HTMLElement>('[data-chat-canvas]')?.offsetHeight ?? 0;
    await until('empty transcript padding is measured', height, (value) => value > 0);
    const before = height();

    view.setComposerPlacement('bottom');
    view.setContentPadding({ bottom: 40 });
    await until('external padding is projected', height, (value) => value === before + 40);
    expect(view.composerSlot).toBeNull();
    expect(host.querySelector('[data-chat-composer-placement]')).toBeNull();
  });
});
