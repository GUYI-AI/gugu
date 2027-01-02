// @vitest-environment jsdom
// The Create Agent page's starters (desktop, and the phone's create page): while it is not known whether the agent gets a
// folder they keep their place, invisible; once known they are drawn as that set — the general ones are never shown first.
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@/components/ui/Illustration', () => ({ Illustration: () => null }));

const { edition } = await import('@gugu/edition/renderer');
const { AgentCreationBody, CreationRoleSetting, CreationSetting } = await import('./agent-creation-body');
const { composerDrafts } = await import('./composer-drafts');

const FOLDER = ['groupAgent.explainFolder', 'groupAgent.writeProgress', 'groupAgent.summarizeFile'];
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

it('puts a page\'s own row after the box, and keeps its place while unknown or hidden', async () => {
  const slot = () => host.querySelector('[data-slot="creation-intro"]');
  const show = async (intro?: Parameters<typeof AgentCreationBody>[0]['intro']) => act(async () => root.render(
    <AgentCreationBody title="t" identity={<span>Name</span>} draftKey="kept-cards" intro={intro} controls={<b data-testid="settings" />} testId="create">
      <textarea />
    </AgentCreationBody>
  ));
  composerDrafts.set('kept-cards', 'Turn sales.csv into a chart');
  await show({ hidden: false, body: <i data-testid="card" /> });
  const box = host.querySelector('textarea')!;
  expect(box.compareDocumentPosition(slot()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(slot()!.querySelector('[data-testid="card"]')).not.toBeNull();
  expect(slot()!.classList).not.toContain('invisible');
  expect(host.querySelector('h1')!.textContent).toBe('t');
  await show({ hidden: true, body: <i data-testid="card" /> });
  expect(slot()!.classList).toContain('invisible');
  expect(slot()!.getAttribute('aria-hidden')).toBe('true');
  await show('pending');
  expect(slot()!.classList).toContain('invisible');
  await show(undefined);
  expect(slot()).toBeNull();
});

it('draws the general starters only when there is definitely no folder', async () => {
  await render(undefined);
  await render(false);
  expect(seen()).toEqual(GENERAL);
});

it('keeps creation settings visible instead of suggesting prompts on desktop', async () => {
  const key = 'creation-settings';
  const read = vi.spyOn(composerDrafts, 'get');
  await act(async () => root.render(
    <AgentCreationBody testId="create" title="Create" identity={<span>Name</span>} draftKey={key}
      hasFolder controls={<button>Folder</button>} />
  ));
  expect(row()).toBeNull();
  const settings = host.querySelector('[data-testid="creation-settings"]');
  expect(settings?.textContent).toBe('Folder');
  expect(read).not.toHaveBeenCalledWith(key);
  read.mockRestore();
  act(() => { composerDrafts.set(key, 'hello'); });
  expect(settings?.isConnected).toBe(true);
  expect(row()).toBeNull();
  act(() => { composerDrafts.set(key, ''); });
});

it.each(['place', 'harness', 'model'] as const)('only marks %s while its required value is missing', async field => {
  await act(async () => root.render(<CreationSetting field={field} missing />));
  expect(host.querySelector('.creation-required')?.textContent).toBe('*');
  await act(async () => root.render(<CreationSetting field={field} missing={false} />));
  expect(host.querySelector('.creation-required')).toBeNull();
  expect(host.querySelector('[data-required]')).not.toBeNull();
});

it.each([false, true])('shows a position only for managed accounts (managed=%s)', async managed => {
  const account = vi.spyOn(edition.account, 'useManaged').mockReturnValue(managed);
  try {
    await act(async () => root.render(<CreationRoleSetting />));
    expect(!!host.querySelector('[data-field="role"] button:disabled')).toBe(managed);
  } finally { account.mockRestore(); }
});
