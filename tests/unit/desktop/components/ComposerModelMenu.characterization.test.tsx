// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerModelMenu, type ComposerModelMenuProps } from '../../../../packages/session-ui/src/react/components/chat-composer/composer-model-menu';
import { MessageProvider } from '../../../../packages/session-ui/src/react/localization/message-provider';
import { clickElement, createReactHarness } from '../../../support/testHarness';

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
    expect(document.querySelector('[data-slot="composer-model-detail"]')?.textContent).toContain('Old model');
    const pressed = document.querySelector('button[aria-pressed="true"]');
    expect(pressed?.textContent).toBe('High');

    const low = [...document.querySelectorAll('button')].find(button => button.textContent === 'Low');
    expect(low).toBeDefined();
    await clickElement(low!);
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith('low');
    expect(onModelChange).not.toHaveBeenCalled();
  });
});
