import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectionInput } from '@shared/extensions/projection-protocol';
import { createServerSessionBrowser, type PageTarget } from './server-session-browser';
import { sessionAppPageInput } from './session-app-page-screen';
import { StandaloneBrowserPool } from './standalone-browser-pool';

const executable = process.env.GUGU_TEST_CHROMIUM;

/** Pinyin typed into a page: the page shows the composition as it changes, then holds only the committed text. */
it.skipIf(!executable)('shows an IME composition in the page while it is composed, and only the committed text after', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-ime-'));
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<title>ime</title><input id="f"><script>
      window.seen = [];
      const f = document.getElementById('f');
      for (const type of ['compositionstart', 'compositionupdate', 'compositionend']) f.addEventListener(type, e => seen.push(type + ':' + e.data));
    </script>`);
  });
  const pool = new StandaloneBrowserPool({
    profilesRoot: directory,
    installation: async () => ({ executable: executable!, version: execFileSync(executable!, ['--version'], { encoding: 'utf8' }).trim() }),
    create: ({ profile, version, executable }) => createServerSessionBrowser({
      binary: () => null, profile, log: { info: vi.fn(), warn: vi.fn() }, standalone: { executable: { path: executable, version } },
    }),
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test port');
    const page = await pool.pageFor({ browserId: 'ime', partition: 'persist:gugu-browser-profile', url: `http://127.0.0.1:${address.port}/`, signal: AbortSignal.timeout(15_000) }) as unknown as PageTarget;
    await vi.waitFor(() => expect(page.getTitle()).toBe('ime'), { timeout: 5000 });
    const read = async () => ((await page.hostCommand('Runtime.evaluate', {
      expression: 'JSON.stringify({ value: document.getElementById("f").value, seen: window.seen.splice(0) })', returnByValue: true,
    })) as { result: { value: string } }).result.value;
    const type = async (input: ProjectionInput) => {
      for (const command of sessionAppPageInput(input, { width: 800, height: 600 }, { buttons: new Set(), keys: new Set() })) await page.input(command.method, command.params);
    };
    await page.hostCommand('Runtime.evaluate', { expression: 'document.getElementById("f").focus()' });

    // Composing: the page has the uncommitted text, and sees the composition events as they happen.
    await type({ kind: 'composition', text: 'ni', cursor: 2 });
    await type({ kind: 'composition', text: 'nih', cursor: 3 });
    expect(JSON.parse(await read())).toEqual({ value: 'nih', seen: ['compositionstart:', 'compositionupdate:ni', 'compositionupdate:nih'] });

    // Committed: only the chosen characters remain, once.
    await type({ kind: 'text', text: '你好', source: 'ime' });
    const committed = JSON.parse(await read()) as { value: string; seen: string[] };
    expect(committed.value).toBe('你好');
    expect(committed.seen.at(-1)).toBe('compositionend:你好');

    // Cancelled: an empty composition takes the uncommitted text away and adds nothing.
    await type({ kind: 'composition', text: 'ma', cursor: 2 });
    await type({ kind: 'composition', text: '', cursor: 0 });
    expect(JSON.parse(await read()).value).toBe('你好');
  } finally {
    server.close();
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
