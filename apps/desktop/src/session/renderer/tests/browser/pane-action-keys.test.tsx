import { act } from 'react';
import { userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { createTabRegistry } from '@renderer/features/tabs/core/tab-provider-registry';
import { PaneValueProvider } from '@renderer/features/tabs/pane-context';
import { PaneStore } from '@renderer/features/tabs/pane-store';
import { useArrowKeyNavigation } from '@renderer/lib/hooks/use-arrow-key-navigation';

it('only navigates and activates the focused workspace action list after a pane switch', async () => {
  const harness = createReactHarness();
  const a = vi.fn(), b = vi.fn();
  const panes = ['a', 'b'].map(viewId => new PaneStore(createTabRegistry([]), { viewId }));
  function List({ open }: { open: (index: number) => void }) {
    useArrowKeyNavigation(2, open);
    return null;
  }
  const render = (active: number) => harness.render(<>
    {panes.map((pane, i) => <PaneValueProvider key={i} paneId={String(i)} pane={pane} isFocusedPane={active === i}>
      <List open={i ? b : a} />
    </PaneValueProvider>)}
  </>);
  try {
    await render(0);
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['ArrowDown', 'Enter']) {
        const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
        await act(async () => { window.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(false);
      }
    }
    expect(a).not.toHaveBeenCalled();
    await act(async () => { await userEvent.keyboard('{ArrowDown}{Enter}'); });
    expect(a).toHaveBeenCalledExactlyOnceWith(1);
    expect(b).not.toHaveBeenCalled();
    await render(1);
    await act(async () => { await userEvent.keyboard('{Enter}'); });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledExactlyOnceWith(0);
    await render(-1);
    await act(async () => { await userEvent.keyboard('{Enter}'); });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  } finally { harness.cleanup(); }
});
