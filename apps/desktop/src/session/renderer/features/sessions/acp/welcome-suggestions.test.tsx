// @vitest-environment jsdom
// The empty conversation's suggestion chips: undefined only while the prompt library is being read (the welcome then waits,
// invisible in its place); with no account, or a failed read, they are known — none — so the welcome is never held back.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const identity = vi.hoisted(() => ({ ownerId: null as string | null }));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shellIdentity', () => ({ useShellIdentity: () => identity.ownerId ? { ownerId: identity.ownerId } : null }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { promptLibrary: { get } } }));

const { useWelcomeSuggestions } = await import('./welcome-suggestions');

let host: HTMLDivElement;
let root: Root;
let seen: unknown[];
function Probe() {
  seen.push(useWelcomeSuggestions());
  return null;
}
const render = async () => { await act(async () => root.render(<Probe />)); };

beforeEach(() => {
  seen = [];
  get.mockReset();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const prompt = (n: number) => ({ id: `p${n}`, title: `t${n}`, prompt: `say ${n}`, extra: true });

it('is known to be none with no account: the welcome is drawn, not held invisible', async () => {
  identity.ownerId = null;
  await render();
  expect(seen).toEqual([[]]);
  expect(get).not.toHaveBeenCalled();
});

it('is not known while the library is read, then gives the first three prompts', async () => {
  identity.ownerId = 'owner-a';
  let answer!: (library: unknown) => void;
  get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await render();
  expect(seen.every((one) => one === undefined)).toBe(true);
  await act(async () => answer({ items: [1, 2, 3, 4].map(prompt), overrides: {} }));
  expect(seen.at(-1)).toEqual([1, 2, 3].map((n) => ({ id: `p${n}`, title: `t${n}`, prompt: `say ${n}` })));
});

it('counts a failed read as known: no suggestions', async () => {
  identity.ownerId = 'owner-b';
  get.mockRejectedValue(new Error('offline'));
  await render();
  expect(seen.at(-1)).toEqual([]);
});
