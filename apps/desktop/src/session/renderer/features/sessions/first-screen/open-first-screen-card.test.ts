// A pressed example writes into the page's box and sends it: ❌ over, or along with, what the person put there.
import { beforeEach, expect, it, vi } from 'vitest';

const prepare = vi.fn();
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { prepareExample: () => prepare() } }, rpcOn: () => ({}), events: {} }));
vi.mock('@renderer/features/sessions/open-folder-project', () => ({ openFolderProject: async () => ({ folder: { projectId: 'p', workspaceId: 'w' } }) }));
vi.mock('@/lib/chat', () => ({ chatService: {} }));
vi.mock('@/lib/groups/groupMounts', () => ({ mountFolder: vi.fn() }));
vi.mock('@/lib/guguLinks', () => ({ openLink: vi.fn() }));
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ enqueueSessionInput: vi.fn() }));
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => null }));
vi.mock('@renderer/features/session-import/continue-local-project', () => ({ continueLocalProject: vi.fn() }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/shell-port', () => ({ shellPort: () => ({}) }));

const { openFirstScreenCard } = await import('./open-first-screen-card');
const { composerDrafts } = await import('../composer-drafts');
const { FIRST_SCREEN_EXAMPLES } = await import('./examples');

const card = { example: FIRST_SCREEN_EXAMPLES[0]! };
const open = (draftKey: string) => openFirstScreenCard(card, { draftKey, deviceId: 'd', translate: () => 'example words' });
const note = [{ chip: { id: 'a', name: 'private.txt' }, file: {} }] as never;

beforeEach(() => prepare.mockReset().mockResolvedValue({ folder: '/Gugu/sample-sales', file: 'sales.csv' }));

it('puts the example in an empty box and marks its words as the card\'s', async () => {
  expect(await open('empty')).toBe(true);
  const draft = composerDrafts.forKey('empty');
  expect(draft.prompt).toBe('example words');
  expect(draft.handoff).toMatchObject({ sendWhenReady: true, words: 'example words' });
  expect(draft.hasOwnInput).toBe(false);
});

it('does not send with a file the person only attached', async () => {
  composerDrafts.forKey('file').setPending(note);
  expect(await open('file')).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
  expect(composerDrafts.forKey('file').pending).toHaveLength(1);
  expect(composerDrafts.forKey('file').handoff).toBeNull();
});

it.each([
  ['types', (key: string) => composerDrafts.set(key, 'my own words'), 'my own words'],
  ['attaches', (key: string) => composerDrafts.forKey(key).setPending(note), ''],
])('stands down when the person %s while the folder is made ready', async (name, act, left) => {
  prepare.mockImplementation(async () => { act(name); return { folder: '/Gugu/sample-sales', file: null }; });
  expect(await open(name)).toBe(false);
  const draft = composerDrafts.forKey(name);
  expect(draft.prompt).toBe(left);
  expect(draft.handoff?.sendWhenReady).toBe(false);
});
