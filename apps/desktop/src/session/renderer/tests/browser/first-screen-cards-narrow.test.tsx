// Narrow first-screen cards put the time under the name. The line must still end where its card ends:
// a few pixels more and the whole pane scrolls sideways.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import '@/styles/tokens.css';

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: () => <span style={{ width: 16, height: 16 }} /> }));
vi.mock('@renderer/lib/ui/relative-time', () => ({ RelativeTime: ({ className }: { className: string }) => <time className={className}>27 minutes ago</time> }));
vi.mock('@renderer/lib/components/cliSpinner', () => ({ CLISpinner: () => null }));

const { FirstScreenCards } = await import('@renderer/features/sessions/first-screen/first-screen-cards');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps the time under the name and inside the card when the cards are narrow', async () => {
  const project = (name: string) =>
    ({ project: { directory: name, name, updatedAt: 0, lastPrompt: 'ask', lastReply: 'reply', sessionCount: 1, session: { engine: 'codex' } } }) as never;
  const host = document.createElement('div');
  host.style.width = '448px';
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<FirstScreenCards picking={null} onPick={() => {}}
    cards={[project('a-rather-long-project-name'), project('website'), project('supplier-statements')]} />));
  for (const card of host.querySelectorAll('.gg-first-screen-card')) {
    const edge = card.getBoundingClientRect().right;
    const name = card.querySelector('.gg-first-screen-name')!.getBoundingClientRect();
    const time = card.querySelector('.gg-first-screen-time')!.getBoundingClientRect();
    expect(time.top).toBeGreaterThanOrEqual(name.bottom);
    expect(time.left).toBeCloseTo(name.left, 0);
    expect(time.right).toBeLessThanOrEqual(edge);
  }
  const row = host.querySelector('.gg-first-screen')!;
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  act(() => root.unmount());
  host.remove();
});
