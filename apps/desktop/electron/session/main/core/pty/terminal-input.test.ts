import { describe, expect, it, vi } from 'vitest';
import type { Pty, PtyExitInfo } from './pty';
import { writeTerminalInput, writeWhenNoDraft } from './terminal-input';

function ptyDouble() {
  const write = vi.fn();
  const exits: Array<(info: PtyExitInfo) => void> = [];
  const pty = {
    write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn(),
    onExit: (handler: (info: PtyExitInfo) => void) => { exits.push(handler); },
  } as unknown as Pty;
  return { pty, write, exit: () => { for (const handler of exits) handler({ exitCode: 0, signal: undefined }); } };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Types `keys` as the person, then asks for a host message; says whether the message went in before `then`. */
async function messageWaits(keys: string[]): Promise<boolean> {
  const target = ptyDouble();
  for (const data of keys) await writeTerminalInput({ pty: target.pty, data, submitSeparationMs: 0 });
  let written = false;
  void writeWhenNoDraft(target.pty, 0, async (write) => { await write('message\r'); written = true; });
  await flush();
  return !written;
}

describe('a submit key keeps the declared separation on both sides', () => {
  it('holds the write after a person\'s Enter, and a person\'s Enter after a write, by the separation', async () => {
    vi.useFakeTimers();
    try {
      const target = ptyDouble();
      const sent = () => target.write.mock.calls.map(([data]) => data).join('|');
      await writeTerminalInput({ pty: target.pty, data: 'hi', submitSeparationMs: 30 });
      const enter = writeTerminalInput({ pty: target.pty, data: '\r', submitSeparationMs: 30 });
      await vi.advanceTimersByTimeAsync(29);
      expect(sent()).toBe('hi');
      await vi.advanceTimersByTimeAsync(1);
      await enter;
      const typed = writeWhenNoDraft(target.pty, 30, (write) => write('message\r'));
      await vi.advanceTimersByTimeAsync(29);
      expect(sent()).toBe('hi|\r');
      await vi.advanceTimersByTimeAsync(1);
      await expect(typed).resolves.toBe('written');
      expect(sent()).toBe('hi|\r|message\r');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('writeWhenNoDraft: the person\'s unsubmitted line', () => {
  it('holds a message while the person has typed text, and lets it through once that line ends', async () => {
    expect(await messageWaits(['h', 'i'])).toBe(true);
    expect(await messageWaits(['\x1b[200~pasted\x1b[201~'])).toBe(true);
    expect(await messageWaits(['h', 'i', '\r'])).toBe(false);
    expect(await messageWaits(['h', 'i', '\x15'])).toBe(false);   // Ctrl-U
    expect(await messageWaits(['h', 'i', '\x03'])).toBe(false);   // Ctrl-C
    expect(await messageWaits(['h', 'i', '\x1b'])).toBe(false);   // Esc
    expect(await messageWaits(['h', 'i', '\x7f', '\x7f'])).toBe(false);
    expect(await messageWaits(['h', 'i', '\x7f'])).toBe(true);
  });

  it('does not take mouse reports, focus reports or cursor keys for typing', async () => {
    // OpenCode turns mouse reporting on: moving the pointer over its terminal sends these.
    expect(await messageWaits(['\x1b[<35;10;5M', '\x1b[<35;11;5M', '\x1b[I', '\x1b[O', '\x1b[A', '\x1bOB'])).toBe(false);
  });

  it('does not take the terminal\'s own answers to a TUI\'s queries for typing', async () => {
    // What the terminal sends back when OpenCode asks at startup: cursor position, mode reports, device
    // attributes and colour reports (ST- and BEL-terminated).
    expect(await messageWaits([
      '\x1b[1;1R', '\x1b[?2004;0$y', '\x1b[?1;2c',
      '\x1b]10;rgb:1f1f/2323/2828\x1b\\', '\x1b]4;1;rgb:cdcd/3131/3131\x1b\\', '\x1b]11;rgb:ffff/ffff/ffff\x07',
    ])).toBe(false);
  });

  it('keeps keys the person presses during a message behind the whole message', async () => {
    const target = ptyDouble();
    let release!: () => void;
    const typed = writeWhenNoDraft(target.pty, 0, async (write) => {
      await write('message');
      await new Promise<void>((resolve) => { release = resolve; });
      await write('\r');
    });
    await flush();
    const key = writeTerminalInput({ pty: target.pty, data: 'x', submitSeparationMs: 0 });
    await flush();
    expect(target.write.mock.calls.map(([data]) => data)).toEqual(['message']);
    release();
    await Promise.all([typed, key]);
    expect(target.write.mock.calls.map(([data]) => data)).toEqual(['message', '\r', 'x']);
  });

  it('answers exited, writing nothing, when the PTY exits while the message waits on a draft', async () => {
    const target = ptyDouble();
    await writeTerminalInput({ pty: target.pty, data: 'draft', submitSeparationMs: 0 });
    const typed = writeWhenNoDraft(target.pty, 0, (write) => write('message\r'));
    target.exit();
    await expect(typed).resolves.toBe('exited');
    expect(target.write.mock.calls.map(([data]) => data)).toEqual(['draft']);
  });
});
