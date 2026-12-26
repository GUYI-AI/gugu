import { observable, runInAction } from 'mobx';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Auto-update in the bell (owner 11-30): the Apps a pass updated as one notice; each update that asks for more, a card that
// opens the App's page, taken away once that version is in. Whether a closed card comes back is lib/notices' rule, not this
// module's: it only says what happened, under a key that names the version asked for.
const h = vi.hoisted(() => ({
  notices: [] as { key?: string; title?: () => string; ongoing?: boolean; action?: { onClick: () => void } }[],
  dismissed: [] as string[],
  withdrawn: [] as string[],
  read: [] as { key: string; read: boolean }[],
  links: [] as unknown[],
}));
const versions = observable.map<string, string>({ kanban: '1.0.0', radar: '0.3.0' });
const names: Record<string, string> = { kanban: 'Kanban', radar: 'Radar' };

vi.mock('@/lib/notices', () => ({
  notify: (notice: (typeof h.notices)[number]) => h.notices.push(notice),
  dismissNotice: (key: string) => h.dismissed.push(key),
  withdrawNotice: (key: string) => h.withdrawn.push(key),
  persistentNotices: { read: () => h.read },
}));
vi.mock('@/lib/guguLinks', () => ({ followLink: (link: unknown) => h.links.push(link) }));
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values: Record<string, unknown>) => `${key} ${JSON.stringify(values)}`,
}));
vi.mock('./installed-apps', () => ({
  // Read inside a reaction, it is tracked as the real one is: a new value whenever the list changed.
  peekInstalledAppsTracked: () => {
    const now = Object.fromEntries(versions);
    return { locale: 'en', appName: (id: string) => names[id], manifestFor: (id: string) => (now[id] ? { id, version: now[id] } : undefined) };
  },
}));

const { noticeAppsAutoUpdated } = await import('./app-update-notices');
const { followRendererSession } = await import('@/lib/replica');

describe('noticeAppsAutoUpdated', () => {
  beforeEach(() => {
    h.notices.length = 0;
    h.dismissed.length = 0;
    h.links.length = 0;
    h.read.length = 0;
  });

  it('the Apps updated in this run are one notice, pass after pass', () => {
    noticeAppsAutoUpdated('local', { updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [] });
    noticeAppsAutoUpdated('local', { updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
    noticeAppsAutoUpdated('local', { updated: [{ id: 'radar', from: '0.4.0', version: '0.5.0' }], asks: [] });
    expect(h.notices.map(({ key, ongoing, title }) => ({ key, ongoing, title: title?.() }))).toEqual([
      { key: 'apps-auto-updated:local#0', ongoing: true, title: 'apps.autoUpdatedOne {"name":"Kanban","version":"2.1.0"}' },
      { key: 'apps-auto-updated:local#0', ongoing: true, title: 'apps.autoUpdatedMany {"count":2,"names":"Kanban and Radar"}' },
      { key: 'apps-auto-updated:local#0', ongoing: true, title: 'apps.autoUpdatedMany {"count":2,"names":"Kanban and Radar"}' },
    ]);
  });

  it('once the person has read the notice, the next update is a new notice naming only the new Apps', () => {
    noticeAppsAutoUpdated('remote', { updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [] });
    h.read.push({ key: 'apps-auto-updated:remote#0', read: true });
    noticeAppsAutoUpdated('remote', { updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
    expect(h.notices.map(({ key, title }) => ({ key, title: title?.() }))).toEqual([
      { key: 'apps-auto-updated:remote#0', title: 'apps.autoUpdatedOne {"name":"Kanban","version":"2.1.0"}' },
      { key: 'apps-auto-updated:remote#1', title: 'apps.autoUpdatedOne {"name":"Radar","version":"0.4.0"}' },
    ]);
  });

  it('an update asking for more: a card to the App\'s page, gone once that version is in', async () => {
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }] });
    const [card] = h.notices;
    expect(card).toMatchObject({ key: 'app-update-asks:kanban@2.1.0', ongoing: true });
    card!.action!.onClick();
    await vi.waitFor(() => expect(h.links).toEqual([{ kind: 'app-detail', extensionId: 'kanban' }]));
    runInAction(() => versions.set('kanban', '2.1.0'));
    expect(h.dismissed).toEqual(['app-update-asks:kanban@2.1.0']);
  });

  it('each version asked for is its own card: a newer one asks again even after the older one was closed', () => {
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'radar', from: '0.3.0', version: '0.5.0' }] });
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'radar', from: '0.3.0', version: '0.6.0' }] });
    expect(h.notices.map(({ key }) => key)).toEqual(['app-update-asks:radar@0.5.0', 'app-update-asks:radar@0.6.0']);
  });

  it('the first news of a run forgets a card closed in an earlier one: the key’s number starts over', () => {
    noticeAppsAutoUpdated('fresh', { updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [] });
    noticeAppsAutoUpdated('fresh', { updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
    expect(h.dismissed).toEqual(['apps-auto-updated:fresh#0']);
  });

  it('an account switch takes its notices away, and the next account’s name only its own Apps', () => {
    followRendererSession('SIGNED_IN', 'account-a');
    h.withdrawn.length = 0;
    noticeAppsAutoUpdated('switched', { updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [{ id: 'radar', from: '0.3.0', version: '0.9.0' }] });
    followRendererSession('SIGNED_IN', 'account-b');
    expect(h.withdrawn).toEqual(expect.arrayContaining(['apps-auto-updated:switched#0', 'app-update-asks:radar@0.9.0']));
    h.notices.length = 0;
    noticeAppsAutoUpdated('switched', { updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
    expect(h.notices.map(({ title }) => title?.())).toEqual(['apps.autoUpdatedOne {"name":"Radar","version":"0.4.0"}']);
  });
});
