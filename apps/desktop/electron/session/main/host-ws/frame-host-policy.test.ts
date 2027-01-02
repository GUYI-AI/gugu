import { describe, expect, it, vi } from 'vitest';
import { decodeHostWsMessage, encodeHostWsMessage, type HostWsClientMessage } from '@shared/lib/ipc/host-ws-protocol';
import { FrameSessionHost, type FramePolicy } from './frame-host';

/** A line with `policy` on it: what the host answers, and a way to say frames to it. */
function line(host: FrameSessionHost, policy: FramePolicy) {
  const answered: unknown[] = [];
  let say: ((frame: string | Uint8Array) => void) | undefined;
  const detach = host.attach({
    send: (frame) => { answered.push(decodeHostWsMessage(frame)); },
    close: () => {},
    onFrame: (cb) => { say = cb; },
    onClose: () => {},
  }, { policy });
  return { answered, detach, say: (message: HostWsClientMessage) => say!(encodeHostWsMessage(message) as string) };
}

describe('a line\'s policy is asked about every frame', () => {
  it('does nothing with a refused frame that is no invoke, and answers a refused invoke', async () => {
    const host = new FrameSessionHost();
    const heard = vi.fn(), ran = vi.fn();
    host.ipcMain.on('fixture.told', heard);
    host.ipcMain.handle('fixture.run', ran);
    const refusing = line(host, () => false);
    try {
      refusing.say({ t: 'sub', channel: 'fixture.news' });
      refusing.say({ t: 'send', channel: 'fixture.told', data: 1 });
      refusing.say({ t: 'invoke', id: 7, channel: 'fixture.run', args: [] });
      host.broadcast('fixture.news', 'news');
      await vi.waitFor(() => expect(refusing.answered).toContainEqual(expect.objectContaining({ t: 'result', id: 7, ok: false })));
      expect(refusing.answered.map((message) => (message as { t: string }).t)).toEqual(['hello', 'result']);
      expect(heard).not.toHaveBeenCalled();
      expect(ran).not.toHaveBeenCalled();
    } finally { refusing.detach(); }
  });

  it('lets the same frames through for a line whose policy allows them', async () => {
    const host = new FrameSessionHost();
    const heard = vi.fn();
    host.ipcMain.on('fixture.told', heard);
    const open = line(host, () => true);
    try {
      open.say({ t: 'sub', channel: 'fixture.news' });
      open.say({ t: 'send', channel: 'fixture.told', data: 1 });
      host.broadcast('fixture.news', 'news');
      await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
      expect(open.answered.map((message) => (message as { t: string }).t)).toContain('event');
    } finally { open.detach(); }
  });
});
