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
const open = (draftKey: string) => openFirstScreenCard(card, { draftKey, deviceId: 'd', locale: 'zh-CN', translate: () => 'example words' });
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

it('keeps a file attached while the models are being read for the person to send', async () => {
  await open('late');
  const draft = composerDrafts.forKey('late');
  draft.setPending(note);
  expect(draft.handoff?.sendWhenReady).toBe(false);
  expect(draft.prompt).toBe('example words');
  expect(draft.pending).toHaveLength(1);
});

it.each(['while the folder is made ready', 'once the words are in'])('does not send past a chosen file still being read, chosen %s', async (when) => {
  const draft = composerDrafts.forKey(when);
  if (when === 'once the words are in') await open(when);
  else prepare.mockImplementation(async () => { draft.holdCardSend(); return { folder: '/Gugu/sample-sales', file: null }; });
  if (when === 'once the words are in') draft.holdCardSend();
  else expect(await open(when)).toBe(false);
  expect(draft.handoff?.sendWhenReady).toBe(false);
});

it('leaves a team hand-off to go when the person adds a file', () => {
  const draft = composerDrafts.forKey('team');
  draft.setHandoff({ hiddenContext: '', sendWhenReady: true, picked: {} as never });
  draft.setPending(note);
  expect(draft.handoff?.sendWhenReady).toBe(true);
});

it('words the example in the language its files were made in, whatever the app turns to meanwhile', async () => {
  const { translateSessionMessage } = await import('@renderer/localization/locale-store');
  const { i18n } = await import('@/i18n/runtime');
  await i18n.changeLanguage('zh-CN');
  prepare.mockImplementation(async () => { await i18n.changeLanguage('en-US'); return { folder: '/Gugu/sample-sales', file: '示例销售表.csv' }; });
  await openFirstScreenCard(card, { draftKey: 'switched', deviceId: 'd', locale: 'zh-CN', translate: translateSessionMessage });
  expect(composerDrafts.forKey('switched').prompt).toMatch(/^看 示例销售表\.csv：/);
});
