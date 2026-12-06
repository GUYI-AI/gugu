import { expect, it, vi } from 'vitest';
import { searchMail } from './mail-client';

const imap = vi.hoisted(() => ({ connect: vi.fn(), search: vi.fn() }));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    on = vi.fn();
    connect = imap.connect;
    search = imap.search;
    getMailboxLock = vi.fn().mockResolvedValue({ release: vi.fn() });
    logout = vi.fn().mockResolvedValue(undefined);
  },
}));

const account = {
  email: 'test@example.com',
  password: 'test',
  imap: { host: 'localhost', port: 143, secure: false },
  smtp: { host: 'localhost', port: 587, secure: false },
};

it.each(['since', 'before'])('rejects a nonexistent calendar day in %s without opening IMAP', async (field) => {
  imap.connect.mockClear();
  await expect(searchMail(account, { [field]: '2026-02-30' })).rejects.toThrow(`${field} must be a date`);
  expect(imap.connect).not.toHaveBeenCalled();
});

it('passes a valid leap day to IMAP at UTC midnight', async () => {
  imap.search.mockResolvedValue([]);
  await expect(searchMail(account, { since: '2028-02-29' })).resolves.toEqual([]);
  expect(imap.search).toHaveBeenCalledWith({ since: new Date('2028-02-29T00:00:00Z') }, { uid: true });
});
