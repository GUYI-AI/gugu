import { expect, it } from 'vitest';
import { ChildAcpProcessHost } from './child-process-host';

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
// A spawn failure (ENOENT) comes out as 'error' and never as 'exit': waiting on exit alone would hang, not fail.
const exitOf = (terminal: { onExit(cb: (status: { exitCode: number | null }) => void): void; onError(cb: (err: Error) => void): void }) =>
  new Promise<{ exitCode: number | null }>((resolve, reject) => { terminal.onExit(resolve); terminal.onError(reject); });
const within = <T>(promise: Promise<T>, ms: number, what: string) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(what)), ms))]);
const readAll = (stream: NodeJS.ReadableStream) => new Promise<string>((resolve) => {
  let text = '';
  stream.on('data', (chunk) => { text += String(chunk); });
  stream.on('end', () => resolve(text));
});

it.skipIf(process.platform === 'win32')('runs a terminal/create command line without args in the shell, as agents send it', async () => {
  const terminal = await new ChildAcpProcessHost().spawnTerminal({ command: 'echo $((611+689)); echo done', args: [], env, cwd: process.cwd() });
  const output = readAll(terminal.stdout);
  const exit = await exitOf(terminal);
  expect(exit.exitCode).toBe(0);
  expect(await output).toBe('1300\ndone\n');
});

it.skipIf(process.platform === 'win32')('spawns command and args as a program and its argv, untouched by a shell', async () => {
  const terminal = await new ChildAcpProcessHost().spawnTerminal({ command: 'printf', args: ['%s|', '$HOME', 'a b'], env, cwd: process.cwd() });
  const output = readAll(terminal.stdout);
  await exitOf(terminal);
  expect(await output).toBe('$HOME|a b|');
});

it.skipIf(process.platform === 'win32')('a kill stops what the shell started, not only the shell', async () => {
  const terminal = await new ChildAcpProcessHost().spawnTerminal({ command: 'sleep 30; echo late', args: [], env, cwd: process.cwd() });
  const output = readAll(terminal.stdout);
  const exited = exitOf(terminal);
  terminal.kill('SIGTERM');
  await exited;
  // The output stream only ends once every process holding it is gone, the sleep included.
  expect(await within(output, 5_000, 'output still open 5 s after the kill: the shell\'s child outlived it')).toBe('');
});
