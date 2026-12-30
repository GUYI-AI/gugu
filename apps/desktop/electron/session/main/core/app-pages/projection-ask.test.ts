import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { AppProjections, type ProjectionSource } from './projection-resources';

const owner = { extensionId: 'browser-use', sessionId: 'task-asked' };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const confirm = { id: 'q1', kind: 'confirm', message: 'Go on?', site: 'example.com' };

function watched() {
  const resources = new AppProjections(() => {});
  const source = { input: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), answer: vi.fn(), refresh: vi.fn(), close: vi.fn() } satisfies ProjectionSource;
  const resource = resources.open(owner, source);
  let sequence = 0;
  const viewer = async (presentation = true) => {
    const packets: ProjectionHostPacket[] = [];
    const connection = resources.connect(owner, resource.id, { transport: 'device', presentation, send: packet => packets.push(packet), onClose: () => () => {} });
    resource.publish({ sequence: ++sequence, width: 640, height: 480, mime: 'image/png', data: 'aGVsbG8=' });
    const generation = packets.find(packet => packet.type === 'state')!.generation;
    const shown = packets.find(packet => packet.type === 'frame')!.frame.sequence;
    await connection.receive({ type: 'ack', generation, frame: shown });
    let sent = 0;
    return {
      ...connection,
      press: () => connection.receive({ type: 'input', generation, frame: shown, sequence: ++sent,
        input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } }),
      answer: (id: string, choice: string) => connection.receive({ type: 'answer', generation, id, choice }),
      asked: () => packets.flatMap(packet => packet.type === 'ask' ? [packet.ask?.id ?? null] : []),
    };
  };
  return { resource, source, viewer };
}

describe('what a watched page asks of its viewer', () => {
  it('goes to the one who last acted, and only their answer counts, once', async () => {
    const s = watched(), looking = await s.viewer(), acting = await s.viewer();
    expect(s.resource.ask(confirm)).toBe(false);
    await acting.press();
    expect(s.resource.ask(confirm)).toBe(true);
    expect(acting.asked()).toEqual(['q1']);
    expect(looking.asked()).toEqual([]);
    await looking.answer('q1', 'ok');
    await acting.answer('other', 'ok');
    expect(s.source.answer).not.toHaveBeenCalled();
    await acting.answer('q1', 'ok');
    await acting.answer('q1', 'ok');
    expect(s.source.answer.mock.calls).toEqual([['q1', 'ok']]);
    expect(acting.asked()).toEqual(['q1', null]);
  });

  it('moves a waiting dialog with the control, and drops a menu that was not this person\'s press', async () => {
    const s = watched(), first = await s.viewer(), second = await s.viewer();
    await first.press();
    s.resource.ask(confirm);
    await second.press();
    expect([first.asked(), second.asked()]).toEqual([['q1', null], ['q1']]);
    await second.answer('q1', 'cancel');
    expect(s.source.answer.mock.calls).toEqual([['q1', 'cancel']]);

    s.resource.ask({ id: 'm1', kind: 'menu', items: [{ id: 'reload' }] });
    await first.press();
    expect(second.asked()).toEqual(['q1', null, 'm1', null]);
    expect(first.asked()).toEqual(['q1', null]);
    expect(s.source.answer.mock.calls.at(-1)).toEqual(['m1', null]);
  });

  it('tells the source when the asked person is gone, and takes a question back when the source does', async () => {
    const s = watched(), viewer = await s.viewer();
    await viewer.press();
    s.resource.ask(confirm);
    s.resource.ask(null);
    expect(viewer.asked()).toEqual(['q1', null]);
    await viewer.answer('q1', 'ok');
    expect(s.source.answer).not.toHaveBeenCalled();
    s.resource.ask(confirm);
    viewer.close();
    await tick();
    expect(s.source.answer.mock.calls).toEqual([['q1', null]]);
    expect(s.resource.ask(confirm)).toBe(false);
  });

  it('leaves the question with the page\'s computer for a viewer that cannot show one', async () => {
    const s = watched(), older = await s.viewer(false);
    await older.press();
    expect(s.resource.ask(confirm)).toBe(false);
    expect(older.asked()).toEqual([]);
  });
});
