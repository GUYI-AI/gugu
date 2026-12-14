import { describe, expect, it, vi } from 'vitest';
import type { Pty, PtyExitInfo } from './pty';
import { spawnLocalPty } from './local-pty';
import { writeHostInput, writeTerminalInput } from './terminal-input';

function ptyDouble() {
  const write = vi.fn();
  const exits: Array<(info: PtyExitInfo) => void> = [];
  let alive = true;
  const pty = {
    isWritable: () => alive,
    write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn(),
    onExit: (handler: (info: PtyExitInfo) => void) => { exits.push(handler); },
  } as unknown as Pty;
  return {
    pty,
    write,
    exit: () => {
      alive = false;
      for (const handler of exits) handler({ exitCode: 0, signal: undefined });
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
      const typed = writeHostInput(target.pty, 30, (write) => write('message\r'));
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


describe('the shared input queue', () => {
  it('keeps keys the person presses during a message behind the whole message', async () => {
    const target = ptyDouble();
    let release!: () => void;
    const typed = writeHostInput(target.pty, 0, async (write) => {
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

});

describe('writeHostInput on a real PTY', () => {
  it('answers exited, not written, when the PTY exits while the message waits out the separation', async () => {
    const pty = spawnLocalPty({
      id: 'terminal-input-exit',
      command: process.execPath,
      // Exits as soon as the line the person submits reaches it.
      args: ['-e', "process.stdout.write('ready\\n'); process.stdin.on('data', () => process.exit(0));"],
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
      cols: 80,
      rows: 24,
    });
    await new Promise<void>((resolve) => pty.onData((data) => { if (data.includes('ready')) resolve(); }));
    const exited = new Promise<void>((resolve) => pty.onExit(() => resolve()));
    const write = vi.spyOn(pty, 'write');
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      await writeTerminalInput({ pty, data: 'x', submitSeparationMs: 0 });
      await writeTerminalInput({ pty, data: '\r', submitSeparationMs: 0 });
      // OpenCode's declared separation, as in production: the message waits 30 ms after the person's Enter.
      const typed = writeHostInput(pty, 30, (type) => type('message\r'));
      await exited;
      await vi.advanceTimersByTimeAsync(30);
      await expect(typed).resolves.toBe('exited');
      expect(write.mock.calls.map(([data]) => data)).toEqual(['x', '\r']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('writeHostInput after the PTY was killed', () => {
  it('answers exited and writes nothing when the PTY was killed but its exit callback has not come yet', async () => {
    // What `detachAll` does: kill, unregister, move on — the exit callback arrives whenever the process is reaped.
    const pty = spawnLocalPty({
      id: 'terminal-input-killed',
      command: process.execPath,
      args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"],
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
      cols: 80,
      rows: 24,
    });
    await new Promise<void>((resolve) => pty.onData((data) => { if (data.includes('ready')) resolve(); }));
    let exitedYet = false;
    const exited = new Promise<void>((resolve) => pty.onExit(() => { exitedYet = true; resolve(); }));
    const write = vi.spyOn(pty, 'write');
    pty.kill();
    const typed = writeHostInput(pty, 30, (type) => type('message\r'));
    expect(exitedYet).toBe(false);
    await expect(typed).resolves.toBe('exited');
    expect(write).not.toHaveBeenCalled();
    await exited;
  });
});

describe('a host message and a PTY killed by detachAll', () => {
  /** The production wrapper's contract: kill() refuses writes at once; the exit callback comes when it comes. */
  function killablePty() {
    const write = vi.fn();
    const exits: Array<(info: PtyExitInfo) => void> = [];
    let writable = true;
    const pty = {
      isWritable: () => writable,
      write: (data: string) => { if (writable) write(data); },
      resize: vi.fn(),
      kill: () => { writable = false; },
      onData: vi.fn(),
      onExit: (handler: (info: PtyExitInfo) => void) => { exits.push(handler); },
    } as unknown as Pty;
    return { pty, write, exit: () => { for (const handler of exits) handler({ exitCode: 0, signal: undefined }); } };
  }

  // The person types x and presses Enter at 100 ms; a message asked for right after it keeps OpenCode's 30 ms
  // separation ⇒ its write is due at 130 ms.
  async function run(detach: { killAt: number; exitAt: number } | null) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      const target = killablePty();
      await writeTerminalInput({ pty: target.pty, data: 'x', submitSeparationMs: 0 });
      await vi.advanceTimersByTimeAsync(100);
      await writeTerminalInput({ pty: target.pty, data: '\r', submitSeparationMs: 0 });
      const typed = writeHostInput(target.pty, 30, (type) => type('message\r'));
      if (detach) {
        setTimeout(() => target.pty.kill(), detach.killAt - 100);
        setTimeout(() => target.exit(), detach.exitAt - 100);
      }
      await vi.advanceTimersByTimeAsync(100);
      return { outcome: await typed, wrote: target.write.mock.calls.map(([data]) => data) };
    } finally {
      vi.useRealTimers();
    }
  }

  it('answers exited with no message bytes when killed before the write and the exit callback comes after it', async () => {
    expect(await run({ killAt: 110, exitAt: 140 })).toEqual({ outcome: 'exited', wrote: ['x', '\r'] });
  });

  it('answers exited with no message bytes when killed and exited before the write', async () => {
    expect(await run({ killAt: 110, exitAt: 120 })).toEqual({ outcome: 'exited', wrote: ['x', '\r'] });
  });

  it('writes the message at the end of the separation when the PTY stays up', async () => {
    expect(await run(null)).toEqual({ outcome: 'written', wrote: ['x', '\r', 'message\r'] });
  });
});
