// @vitest-environment jsdom
// The first screen's row: an icon and a name each, whether a project to go on with or an example.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FIRST_SCREEN_EXAMPLES } from './examples';
import type { FirstScreenCard } from './first-screen-model';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: ({ id }: { id: string }) => <i data-agent={id} /> }));
vi.mock('@renderer/lib/components/cliSpinner', () => ({ CLISpinner: () => <i data-spinner /> }));

const { FirstScreenCards } = await import('./first-screen-cards');

const project = { project: { directory: '/work/site', name: 'site', sessionCount: 1, session: { engine: 'codex' } } } as FirstScreenCard;
const example = { example: FIRST_SCREEN_EXAMPLES[0]! };

it('names each card without a picture, and holds them all while one opens', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const pick = vi.fn();
  const show = (picking: string | null) => act(async () => root.render(<FirstScreenCards cards={[project, example]} picking={picking} onPick={pick} />));
  const buttons = () => [...host.querySelectorAll('button')];
  await show(null);
  expect(buttons().map((one) => one.textContent)).toEqual(['site', example.example.name]);
  expect(host.querySelector('img')).toBeNull();
  expect(buttons()[0]!.querySelector('[data-agent=codex]')).not.toBeNull();
  act(() => buttons()[1]!.click());
  expect(pick).toHaveBeenCalledWith(example);
  await show('/work/site');
  expect(buttons().every((one) => one.disabled)).toBe(true);
  expect(buttons()[0]!.getAttribute('aria-busy')).toBe('true');
  expect(buttons()[0]!.querySelector('[data-spinner]')).not.toBeNull();
  act(() => root.unmount());
});
