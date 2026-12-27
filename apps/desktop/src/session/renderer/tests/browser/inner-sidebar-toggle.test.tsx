import { useState } from 'react';
import { expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { SidebarGroupToggle } from '@renderer/features/sidebar/sidebar-group-toggle';
import { sidebarGroupHeaderClass } from '@renderer/features/sidebar/sidebar-primitives';
import '@/styles/tokens.css';
import '@renderer/index.css';

function Section() {
  const [collapsed, setCollapsed] = useState(false);
  return <div className={sidebarGroupHeaderClass}>
    <SidebarGroupToggle label="My topics" ariaLabel={collapsed ? 'Expand' : 'Collapse'} count={0}
      collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />
  </div>;
}

it('keeps the section arrow visible away from the header, including after reopening it', async () => {
  const harness = createReactHarness();
  try {
    await harness.render(<><Section /><button type="button">Outside</button></>);
    const [toggle, outside] = harness.container.querySelectorAll('button');
    for (const expanded of [true, false, true]) {
      await userEvent.hover(outside!);
      expect(toggle!.getAttribute('aria-expanded')).toBe(String(expanded));
      expect(getComputedStyle(toggle!.querySelector('svg')!).opacity).toBe('1');
      await userEvent.click(toggle!);
    }
  } finally {
    await harness.cleanup();
  }
});
