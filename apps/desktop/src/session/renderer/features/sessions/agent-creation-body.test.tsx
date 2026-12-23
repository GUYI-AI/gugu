// @vitest-environment jsdom
// The Create Agent page's starters (desktop, and the phone's create page): while it is not known whether the agent gets a
// folder they keep their place, invisible; once known they are drawn as that set — the general ones are never shown first.
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@/components/ui/Illustration', () => ({ Illustration: () => null }));

const { AgentCreationBody } = await import('./agent-creation-body');
const { composerDrafts } = await import('./composer-drafts');

const FOLDER = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'];
const GENERAL = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'];

let host: HTMLDivElement;
let root: Root;
/** Every commit: the starters a person sees (none while the row is invisible). */
let frames: string[][];
const row = () => host.querySelector('[data-slot="composer-empty-starters"]')!;
const seen = () => row().classList.contains('invisible') ? [] : [...row().querySelectorAll('button')].map((one) => one.textContent ?? '');

function Page({ hasFolder }: { hasFolder?: boolean }) {
  useLayoutEffect(() => { frames.push(seen()); });
  return <AgentCreationBody title="Create an Agent" draftKey="starters-test" hasFolder={hasFolder} controls={null} testId="create" />;
}
const render = async (hasFolder?: boolean) => { await act(async () => root.render(<Page hasFolder={hasFolder} />)); };

beforeEach(() => {
  frames = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('keeps the row in its place, invisible and hidden from readers, while the folder is not known', async () => {
  await render(undefined);
  expect(row().classList).toContain('invisible');
  expect(row().getAttribute('aria-hidden')).toBe('true');
  expect(row().querySelectorAll('button')).toHaveLength(3);
});

it('draws the folder starters once a folder is known, never the general ones before them', async () => {
  await render(undefined);
  await render(true);
  expect(row().classList).not.toContain('invisible');
  expect(row().hasAttribute('aria-hidden')).toBe(false);
  expect(seen()).toEqual(FOLDER);
  expect(frames.some((frame) => frame.some((label) => GENERAL.includes(label)))).toBe(false);
});

it('keeps the first screen\'s cards while the words of a pressed one are on their way, not while the person types', async () => {
  const card = () => host.querySelector('[data-testid="card"]')!.parentElement!;
  const show = async (keep: boolean) => act(async () => root.render(
    <AgentCreationBody title="t" draftKey="kept-cards" intro={{ title: 'Go on', keep, body: <i data-testid="card" /> }} controls={null} testId="create" />
  ));
  composerDrafts.set('kept-cards', 'Turn sales.csv into a chart');
  await show(true);
  expect(card().classList).not.toContain('invisible');
  expect(host.querySelector('h1')!.textContent).toBe('Go on');
  await show(false);
  expect(card().classList).toContain('invisible');
});

it('draws the general starters only when there is definitely no folder', async () => {
  await render(undefined);
  await render(false);
  expect(seen()).toEqual(GENERAL);
});
