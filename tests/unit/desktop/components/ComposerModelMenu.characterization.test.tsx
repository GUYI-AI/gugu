// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerModelMenu, type ComposerModelMenuProps } from '../../../../packages/session-ui/src/react/components/chat-composer/composer-model-menu';
import { menuRow } from '../../../../packages/session-ui/src/styles/recipes/menu.css';
import { MessageProvider } from '../../../../packages/session-ui/src/react/localization/message-provider';
import { clickElement, createReactHarness, waitForCondition } from '../../../support/testHarness';

const modelItems: ComposerModelMenuProps['modelItems'] = [
  { id: 'old', name: 'Old model' },
  { id: 'new', name: 'New model', modelFeatures: { defaultEffortId: 'low' } },
];
const menuProps = {
  panel: { kind: 'shown', modelRow: 'list' },
  selectedModel: 'old',
  modelItems,
  effortItems: [],
} satisfies ComposerModelMenuProps;

const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="composer-model-trigger"]');
const openPanel = () => document.querySelector('[data-slot="combobox-content"]');
const translate = (key: string) => key;

describe('composer model menu', () => {
  let harness: ReturnType<typeof createReactHarness>;
  const renderMenu = (props: Partial<ComposerModelMenuProps>) => harness.render(
    <MessageProvider locale="en-US" translate={translate}>
      <ComposerModelMenu {...menuProps} {...props} />
    </MessageProvider>,
  );

  beforeEach(() => { harness = createReactHarness(); });
  afterEach(() => { harness.cleanup(); });

  it('draws what it last showed only while the model is still unread', async () => {
    const unread = {
      panel: { kind: 'hidden' }, selectedModel: '', modelItems: [],
      lastShown: { name: 'Old model', effort: 'High' },
    } satisfies Partial<ComposerModelMenuProps>;
    const last = () => document.querySelector('[data-testid="composer-model-last"]');
    await renderMenu({ ...unread, modelUnknown: true });
    expect(last()?.textContent).toBe('Old model High');
    expect(last()?.getAttribute('aria-busy')).toBe('true');
    expect(trigger()).toBeNull();

    await renderMenu({ ...unread, modelUnknown: false });
    expect(last()).toBeNull();
  });

  it('keeps the registered command current and tears it down when the trigger is disabled', async () => {
    const cleanup = vi.fn();
    const firstOpen = vi.fn();
    const currentOpen = vi.fn();
    const register = vi.fn((_trigger: HTMLButtonElement, _open: () => void) => cleanup);
    await renderMenu({ onOpen: firstOpen, registerOpenCommand: register });
    expect(register).toHaveBeenCalledExactlyOnceWith(trigger(), expect.any(Function));
    expect(openPanel()).toBeNull();

    await renderMenu({ onOpen: currentOpen, registerOpenCommand: register });
    expect(register).toHaveBeenCalledOnce();
    const [, open] = register.mock.calls[0]!;
    await act(async () => { open(); });
    expect(firstOpen).not.toHaveBeenCalled();
    expect(currentOpen).toHaveBeenCalledOnce();
    expect(openPanel()).not.toBeNull();

    await renderMenu({ disabled: true, onOpen: currentOpen, registerOpenCommand: register });
    expect(cleanup).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledOnce();
  });

  it.each([
    { picked: 'high', offered: true, expected: 'high' },
    { picked: 'high', offered: false, expected: 'low' },
    { picked: undefined, offered: true, expected: 'low' },
  ])('selects the new model with effort $expected', async ({ picked, offered, expected }) => {
    const onModelChange = vi.fn();
    await renderMenu({
      selectedEffort: 'high', pickedEffort: picked, onModelChange,
      effortOptionsForModel: () => ({ low: { name: 'Low' }, high: { name: 'High', disabled: !offered } }),
    });
    await clickElement(trigger()!);
    const nextModel = document.querySelector<HTMLElement>('[data-model-option-id="new"]');
    expect(nextModel).not.toBeNull();
    await clickElement(nextModel!);
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith('new', expected);
  });

  it('gives the passive rate row the same inset recipe as the thinking row', async () => {
    await renderMenu({
      modelItems: [{ id: 'old', name: 'Old model', creditRate: '1.00x' }],
      effortItems: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
      selectedEffort: 'high', onEffortChange: vi.fn(),
    });
    await clickElement(trigger()!);
    const selected = document.querySelector<HTMLElement>('[data-model-option-id="old"]')!;
    await act(async () => { selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    const detail = document.querySelector('[data-slot="composer-model-detail"]');
    const rateValue = detail?.querySelector('[data-slot="composer-model-detail-rate"]');
    expect(detail?.querySelector('button')?.classList.contains(menuRow)).toBe(true);
    expect(rateValue?.parentElement?.classList.contains(menuRow)).toBe(true);
  });

  it('opens the current model’s effort choices from its row and commits the choice', async () => {
    const onEffortChange = vi.fn();
    const onModelChange = vi.fn();
    await renderMenu({
      effortItems: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
      selectedEffort: 'high', onEffortChange, onModelChange,
    });
    await clickElement(trigger()!);
    const selected = document.querySelector<HTMLElement>('[data-model-option-id="old"]');
    expect(selected).not.toBeNull();
    await act(async () => {
      selected!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]')?.textContent).toContain('Old model');
    const pressed = document.querySelector('button[aria-pressed="true"]');
    expect(pressed?.textContent).toBe('High');

    const low = [...document.querySelectorAll('button')].find(button => button.textContent === 'Low');
    expect(low).toBeDefined();
    await clickElement(low!);
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith('low');
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('offers Fast only on the focused model that supports it, then switches and requests Fast together', async () => {
    const onModelChange = vi.fn();
    const onFastModeChange = vi.fn();
    const options = [
      { id: 'old', name: 'Current model', modelFeatures: { defaultEffortId: 'low' } },
      { id: 'new', name: 'Fast target', modelFeatures: { defaultEffortId: 'low', fastSupported: true } },
      { id: 'no-fast', name: 'No Fast', modelFeatures: { defaultEffortId: 'low', fastSupported: false } },
    ];
    await renderMenu({ modelItems: options, onModelChange, onFastModeChange,
      effortOptionsForModel: () => ({ low: { name: 'Low' }, high: { name: 'High' } }) });
    await clickElement(trigger()!);
    const openDetails = async (id: string) => {
      const row = document.querySelector<HTMLElement>(`[data-model-option-id="${id}"]`)!;
      await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    };
    await openDetails('no-fast');
    expect(document.querySelector('[data-slot="composer-model-detail"]')?.textContent).toContain('No Fast');
    expect(document.querySelector('[data-fast-mode-toggle]')).toBeNull();
    await openDetails('new');
    expect(document.querySelector('[data-slot="composer-model-detail"]')?.textContent).toContain('Fast target');
    const fast = document.querySelector<HTMLButtonElement>('[data-fast-mode-toggle]');
    expect(fast?.getAttribute('aria-checked')).toBe('false');
    await clickElement(fast!);
    expect(onModelChange).toHaveBeenCalledExactlyOnceWith('new', 'low', false, true);
    expect(onFastModeChange).not.toHaveBeenCalled();
  });

  it('keeps the selected /effort card under a parked pointer until the pointer moves', async () => {
    await renderMenu({
      openRequest: 1, openEffortRequest: 1, selectedEffort: 'high', onEffortChange: vi.fn(),
      effortItems: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
    });
    const detail = () => document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]');
    expect(detail()?.textContent).toContain('Old model');
    expect(document.querySelector('button[aria-pressed="true"]')?.textContent).toBe('High');

    const otherModel = document.querySelector<HTMLElement>('[data-model-option-id="new"]')!;
    await act(async () => {
      otherModel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 80, clientY: 100 }));
    });
    expect(detail()?.textContent).toContain('Old model');

    await act(async () => {
      otherModel.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 80, clientY: 100 }));
    });
    expect(detail()?.textContent).toContain('Old model');

    await act(async () => {
      const move = new MouseEvent('mousemove', { bubbles: true, clientX: 84, clientY: 100 });
      // jsdom does not yet populate the browser's native movement fields.
      Object.defineProperties(move, { movementX: { value: 4 }, movementY: { value: 0 } });
      otherModel.dispatchEvent(move);
    });
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'moving the pointer changes the detail card');
  });

  it('closes the detail card while the list scrolls and opens it for the hovered row once the scroll ends', async () => {
    await renderMenu({});
    await clickElement(trigger()!);
    const row = document.querySelector<HTMLElement>('[data-model-option-id="old"]')!;
    await act(async () => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    const detail = () => document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]');
    expect(detail()).not.toBeNull();

    await act(async () => { detail()!.dispatchEvent(new Event('scroll')); });
    expect(detail()).not.toBeNull();

    const list = row.parentElement!;
    await act(async () => { list.dispatchEvent(new Event('scroll')); });
    await waitForCondition(() => detail() === null, 'detail card closes after the list scrolls');

    const hovered = document.querySelector<HTMLElement>('[data-model-option-id="new"]')!;
    await act(async () => { row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: hovered })); });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(detail()).toBeNull();

    await act(async () => { list.dispatchEvent(new Event('scrollend')); });
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'hovered row opens its card after the scroll');
  });

  it('reopens the card for the same row when a short scroll leaves the pointer on it', async () => {
    await renderMenu({});
    await clickElement(trigger()!);
    const row = document.querySelector<HTMLElement>('[data-model-option-id="new"]')!;
    const detail = () => document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]');
    await act(async () => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null })); });
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'hovered row opens its card');

    await act(async () => { row.parentElement!.dispatchEvent(new Event('scroll')); });
    await waitForCondition(() => detail() === null, 'detail card closes after the list scrolls');
    // The closed card stays mounted beside the list: removing it would flip the list popup's :last-child.
    expect(document.querySelector('[data-hover-card] [data-slot="composer-model-detail"]')).not.toBeNull();
    await act(async () => { row.parentElement!.dispatchEvent(new Event('scrollend')); });
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'the same row opens its card again');
  });

  it('opens a row’s card only after the pointer rests on it', async () => {
    await renderMenu({});
    await clickElement(trigger()!);
    const row = document.querySelector<HTMLElement>('[data-model-option-id="new"]')!;
    const detail = () => document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]');
    await act(async () => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null })); });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(detail()).toBeNull();
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'the card opens after the dwell');
  });

  it('keeps the highlight still while the list scrolls under the pointer', async () => {
    await renderMenu({});
    await clickElement(trigger()!);
    const [first, second] = [...document.querySelectorAll<HTMLElement>('[data-model-option-id]')];
    const list = first!.parentElement!;
    const move = async (row: HTMLElement) => {
      await act(async () => {
        row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
      });
    };
    await move(first!);
    await waitForCondition(() => first!.hasAttribute('data-highlighted'), 'the pointer highlights its row');

    await act(async () => { list.dispatchEvent(new Event('scroll')); });
    await move(second!);
    expect(second!.hasAttribute('data-highlighted')).toBe(false);

    await act(async () => { list.dispatchEvent(new Event('scrollend')); });
    await move(second!);
    await waitForCondition(() => second!.hasAttribute('data-highlighted'), 'the highlight follows the pointer again');
  });

  it('moves the detail card from row to row without re-rendering the other rows', async () => {
    let idleRowRenders = 0;
    const idle = { id: 'idle', get name() { idleRowRenders += 1; return 'Idle model'; } };
    await renderMenu({ modelItems: [...modelItems, idle] });
    await clickElement(trigger()!);
    const detail = () => document.querySelector('[data-hover-card][data-open] [data-slot="composer-model-detail"]');
    const hover = async (from: HTMLElement | null, to: HTMLElement) => {
      await act(async () => {
        from?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to }));
        to.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: from }));
      });
    };
    const old = document.querySelector<HTMLElement>('[data-model-option-id="old"]')!;
    const next = document.querySelector<HTMLElement>('[data-model-option-id="new"]')!;
    await hover(null, old);
    await waitForCondition(() => detail()?.textContent?.includes('Old model') === true, 'first row opens its card');

    idleRowRenders = 0;
    await hover(old, next);
    await waitForCondition(() => detail()?.textContent?.includes('New model') === true, 'the card follows the pointer');
    await hover(next, old);
    await waitForCondition(() => detail()?.textContent?.includes('Old model') === true, 'and back');
    expect(idleRowRenders).toBe(0);
  });
});
