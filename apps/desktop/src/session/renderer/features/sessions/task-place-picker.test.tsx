// @vitest-environment jsdom
// The new task's folder picker: a device, then a folder, in one list (owner 11-28 picker spec).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskPlace } from './task-places';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string, values: Record<string, string> = {}) => `${key}${values.machine ? `:${values.machine}` : ''}` }),
}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: { pickableMachineIds: () => ['box'], device: (id: string) => ({ label: id === 'box' ? 'Build box' : id }) },
}));
const recent: TaskPlace[] = [
  { machine: null, path: '/me/notes', projectId: 'p-notes' },
  { machine: 'box', path: '/srv/api', projectId: 'p-api' },
];
vi.mock('./task-places', async (original) => ({ ...await original<object>(), recentPlaces: (except: ReadonlySet<string>) => recent.filter((place) => !except.has(`${place.machine ?? ''}\u0000${place.path}`)) }));
vi.mock('@/components/Avatar', () => ({ Avatar: ({ seed }: { seed: string }) => <i data-avatar={seed} /> }));
vi.mock('@/lib/identityDirectoryBridge', () => ({ readIdentityDirectoryBridge: () => null }));

const { TaskPlacePicker } = await import('./task-place-picker');

const inGroup: TaskPlace[] = [
  { machine: 'box', path: '/srv/app', projectId: 'p-app', agentIds: ['a1', 'a2', 'a3', 'a4', 'a5'] },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const all = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)];
const sections = () => all('[data-testid="task-place-list"] [role="group"]').map((group) => [group.getAttribute('aria-label'), ...[...group.querySelectorAll('[data-testid="task-place"]')].map((row) => row.getAttribute('title'))]);
async function open(chosen?: TaskPlace) {
  const onChoose = vi.fn();
  await act(async () => root.render(<TaskPlacePicker chosen={chosen} inGroup={inGroup} onChoose={onChoose} />));
  await act(async () => document.body.querySelector<HTMLElement>('[data-testid="composer-folder-picker"]')!.click());
  return onChoose;
}

describe('TaskPlacePicker', () => {
  it('no device chosen: every machine in one list, in-use first, each row tagged with its machine', async () => {
    await open();
    expect(sections()).toEqual([
      ['task.folderInGroup', '/srv/app'],
      ['task.folderRecent', '/me/notes', '/srv/api'],
    ]);
    expect(all('[data-testid="task-place-device"]').map((tag) => tag.textContent)).toEqual(['Build box', 'task.deviceLocal', 'Build box']);
    expect(all('[data-testid="task-place-device-filter"]').every((chip) => chip.getAttribute('aria-pressed') === 'false')).toBe(true);
  });

  it('in-use rows show up to three of my agents, then +N', async () => {
    await open();
    const faces = document.body.querySelector('[data-testid="task-place-agents"]')!;
    expect([...faces.querySelectorAll('[data-avatar]')].map((face) => face.getAttribute('data-avatar'))).toEqual(['a1', 'a2', 'a3']);
    expect(faces.textContent).toBe('+2');
  });

  it('a device chosen keeps only its folders in the same sections; choosing it again clears the filter', async () => {
    await open();
    const box = all('[data-testid="task-place-device-filter"]').find((chip) => chip.textContent === 'Build box')!;
    await act(async () => box.click());
    expect(sections()).toEqual([
      ['task.folderInGroup', '/srv/app'],
      ['task.folderRecent', '/srv/api'],
    ]);
    expect(all('[data-testid="task-place-device"]')).toHaveLength(0);
    expect(document.body.querySelector('[data-testid="task-place-pick"]')!.textContent).toBe('task.folderPickOn:Build box');
    await act(async () => box.click());
    expect(sections()).toHaveLength(2);
    expect(all('[data-testid="task-place"]')).toHaveLength(3);
  });

  it('search only filters the list; choosing a row hands it over', async () => {
    const onChoose = await open();
    const search = document.body.querySelector<HTMLInputElement>('[data-testid="task-place-picker"] input')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(search, 'notes');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(sections()).toEqual([['task.folderRecent', '/me/notes']]);
    expect(document.body.querySelector('[data-testid="task-place-pick"]')).not.toBeNull();
    await act(async () => all('[data-testid="task-place"]')[0]!.click());
    expect(onChoose).toHaveBeenCalledWith(recent[0]);
  });
});
