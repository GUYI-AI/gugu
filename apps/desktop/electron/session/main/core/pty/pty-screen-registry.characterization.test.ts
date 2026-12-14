import { beforeEach, expect, it, vi } from 'vitest';
import { ptyExitChannel } from '@shared/core/pty/ptyEvents';
import { PtyScreen } from './pty-screen';
import { ptySessionRegistry } from './pty-session-registry';
import type { Pty, PtyExitInfo } from './pty';

const events = vi.hoisted(() => ({ emit: vi.fn(), off: vi.fn() }));
vi.mock('@main/lib/events', () => ({ events: { emit: events.emit, on: () => events.off } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

const INITIAL_SIZE = { cols: 80, rows: 24 };
beforeEach(() => { events.emit.mockClear(); events.off.mockClear(); });

function fakePty() {
  let sendOutput = (_data: string) => {};
  let exit = (_info: PtyExitInfo) => {};
  const pty = {
    isWritable: () => true, write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
    onData: (receive) => { sendOutput = receive; },
    onExit: (receive) => { exit = receive; },
  } satisfies Pty;
  return { pty, output: (data: string) => sendOutput(data), exit: (info: PtyExitInfo) => exit(info) };
}

it('reports the current foreground and background when the screen receives color queries', async () => {
  const screen = new PtyScreen(INITIAL_SIZE);
  const reply = vi.fn();
  let colors = { foreground: '#123456', background: '#000000' };
  screen.answerColorQueries(() => colors, reply);
  try {
    screen.write('\x1b]10;?\x07');
    await screen.snapshot();
    expect(reply).toHaveBeenNthCalledWith(1, '\x1b]10;rgb:1212/3434/5656\x1b\\');
    colors = { foreground: '#123456', background: '#abcdef' };
    screen.write('\x1b]11;?\x07');
    await screen.snapshot();
    expect(reply).toHaveBeenNthCalledWith(2, '\x1b]11;rgb:abab/cdcd/efef\x1b\\');
    expect(reply).toHaveBeenCalledTimes(2);
  } finally {
    screen.dispose();
  }
});

it('applies an early resize to the replacement and keeps its final screen after exit', async () => {
  const id = 'resize-and-exit';
  const original = fakePty();
  const replacement = fakePty();
  try {
    expect(ptySessionRegistry.resize(id, 112, 35)).toBe(false);
    ptySessionRegistry.register(id, original.pty, { size: INITIAL_SIZE });
    ptySessionRegistry.register(id, replacement.pty, { size: INITIAL_SIZE, preserveBufferOnExit: true });
    expect(original.pty.resize).toHaveBeenCalledExactlyOnceWith(112, 35);
    expect(replacement.pty.resize).toHaveBeenCalledExactlyOnceWith(112, 35);
    original.exit({ exitCode: 1 });
    expect(ptySessionRegistry.get(id)).toBe(replacement.pty);
    expect(events.emit).not.toHaveBeenCalledWith(ptyExitChannel, { exitCode: 1 }, id);

    replacement.output('last output');
    replacement.exit({ exitCode: 0 });
    expect(events.emit).toHaveBeenCalledWith(ptyExitChannel, { exitCode: 0 }, id);
    expect(ptySessionRegistry.get(id)).toBeUndefined();
    expect((await ptySessionRegistry.screenText(id, 35)).join('\n')).toContain('last output');
  } finally {
    ptySessionRegistry.unregister(id);
  }
});
