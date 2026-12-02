import { observable, runInAction } from 'mobx';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Auto-update in the bell (owner 11-30): the Apps a pass updated as one notice; each update that asks for more, a card that
// opens the App's page, put back by no later pass once closed, and taken away once that version is in.
const h = vi.hoisted(() => ({
  notices: [] as { key?: string; title?: () => string; ongoing?: boolean; action?: { onClick: () => void }; onDismiss?: () => void }[],
  dismissed: [] as string[],
  links: [] as unknown[],
}));
const versions = observable.map<string, string>({ kanban: '1.0.0', radar: '0.3.0' });
const names: Record<string, string> = { kanban: 'Kanban', radar: 'Radar' };

vi.mock('@/lib/notices', () => ({
  notify: (notice: (typeof h.notices)[number]) => h.notices.push(notice),
  dismissNotice: (key: string) => h.dismissed.push(key),
}));
vi.mock('@/lib/guguLinks', () => ({ followLink: (link: unknown) => h.links.push(link) }));
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values: Record<string, unknown>) => `${key} ${JSON.stringify(values)}`,
}));
vi.mock('./installed-extensions', () => ({
  // Read inside a reaction, it is tracked as the real one is: a new value whenever the list changed.
  peekInstalledAppsTracked: () => {
    const now = Object.fromEntries(versions);
    return { locale: 'en', appName: (id: string) => names[id], manifestFor: (id: string) => (now[id] ? { id, version: now[id] } : undefined) };
  },
}));

const { noticeAppsAutoUpdated } = await import('./app-update-notices');

describe('noticeAppsAutoUpdated', () => {
  beforeEach(() => {
    h.notices.length = 0;
    h.dismissed.length = 0;
    h.links.length = 0;
  });

  it('the Apps updated in this run are one notice, pass after pass, until it is closed', () => {
    noticeAppsAutoUpdated('local', { updated: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }], asks: [] });
    noticeAppsAutoUpdated('local', { updated: [{ id: 'radar', from: '0.3.0', version: '0.4.0' }], asks: [] });
    h.notices[1]!.onDismiss!();
    noticeAppsAutoUpdated('local', { updated: [{ id: 'radar', from: '0.4.0', version: '0.5.0' }], asks: [] });
    expect(h.notices.map(({ key, ongoing, title }) => ({ key, ongoing, title: title?.() }))).toEqual([
      { key: 'apps-auto-updated:local', ongoing: true, title: 'extensions.autoUpdatedOne {"name":"Kanban","version":"2.1.0"}' },
      { key: 'apps-auto-updated:local', ongoing: true, title: 'extensions.autoUpdatedMany {"count":2,"names":"Kanban and Radar"}' },
      { key: 'apps-auto-updated:local', ongoing: true, title: 'extensions.autoUpdatedOne {"name":"Radar","version":"0.5.0"}' },
    ]);
  });

  it('an update asking for more: a card to the App\'s page, gone once that version is in', async () => {
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'kanban', from: '1.0.0', version: '2.1.0' }] });
    const [card] = h.notices;
    expect(card).toMatchObject({ key: 'app-update-asks:kanban', ongoing: true });
    card!.action!.onClick();
    await vi.waitFor(() => expect(h.links).toEqual([{ kind: 'app-detail', extensionId: 'kanban' }]));
    runInAction(() => versions.set('kanban', '2.1.0'));
    expect(h.dismissed).toEqual(['app-update-asks:kanban']);
  });

  it('a card closed is not put back by the next pass', () => {
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'radar', from: '0.3.0', version: '0.5.0' }] });
    h.notices[0]!.onDismiss!();
    noticeAppsAutoUpdated('local', { updated: [], asks: [{ id: 'radar', from: '0.3.0', version: '0.5.0' }] });
    expect(h.notices).toHaveLength(1);
  });
});
