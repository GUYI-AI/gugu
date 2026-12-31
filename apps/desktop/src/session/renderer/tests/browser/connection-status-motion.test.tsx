import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ConnectionStatus } from '@/components/connection/ConnectionStatus';
import { RETAINED_SURFACE_HIDDEN_STYLE, SurfaceShown } from '@/lib/retainedSurface';

it('stops the connection pulse on a retained page and resumes it when shown', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const show = (shown: boolean) => flushSync(() => root.render(
    <div style={shown ? undefined : RETAINED_SURFACE_HIDDEN_STYLE}>
      <SurfaceShown shown={shown}><ConnectionStatus state="connecting" word="Connecting" /></SurfaceShown>
    </div>
  ));
  const pulses = () => host.getAnimations({ subtree: true }).filter(a => (a as CSSAnimation).animationName === 'gg-conn-breathe');
  try {
    show(true);
    const [pulse] = pulses();
    expect(pulse?.playState).toBe('running');
    show(false);
    expect(host.querySelector('[role=status]')?.textContent).toBe('Connecting');
    expect(pulse!.playState).toBe('idle');
    expect(pulses()).toHaveLength(0);
    show(true);
    expect(pulses()).toHaveLength(1);
    expect(pulses()[0]!.playState).toBe('running');
  } finally {
    root.unmount();
    host.remove();
  }
});
