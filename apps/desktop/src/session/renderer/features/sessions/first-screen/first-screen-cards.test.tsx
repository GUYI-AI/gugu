// @vitest-environment jsdom
// A card says what was said as plain text, by the chat list's rule: pipes the writer typed stay.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: () => null }));
vi.mock('@renderer/lib/ui/relative-time', () => ({ RelativeTime: () => null }));
vi.mock('@renderer/lib/components/cliSpinner', () => ({ CLISpinner: () => null }));

const { FirstScreenCards } = await import('./first-screen-cards');

it('drops Markdown marks and link targets, keeps a leading pipe and a pipe in code', async () => {
  const project = (directory: string, lastPrompt: string, lastReply: string) =>
    ({ project: { directory, name: directory, updatedAt: 0, lastPrompt, lastReply, sessionCount: 1, session: { engine: 'codex' } } }) as never;
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(<FirstScreenCards picking={null} onPick={() => {}} cards={[
    project('a', '|x| = 1', '## Done\n\nSee [index.html](/Users/me/index.html), **three** sizes.'),
    project('b', 'filter with `a | b`', '| size | price |\n|---|---|\n| small | 18 |'),
  ]} />));
  expect([...host.querySelectorAll('.gg-first-screen-ask')].map((one) => one.textContent)).toEqual(['|x| = 1', 'filter with `a | b`']);
  expect([...host.querySelectorAll('.gg-first-screen-reply')].map((one) => one.textContent))
    .toEqual(['Done See index.html, three sizes.', 'size price small 18']);
  act(() => root.unmount());
});
