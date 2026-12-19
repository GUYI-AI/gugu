import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { createPageProtocol } from './page-protocol';
import { createServerSessionBrowser, type PageTarget } from './server-session-browser';
import { StandaloneBrowserPool } from './standalone-browser-pool';

const executable = process.env.GUGU_TEST_CHROMIUM;
const size = (base64: string) => { const header = Buffer.from(base64.slice(base64.indexOf(',') + 1).slice(0, 32), 'base64'); return [header.readUInt32BE(16), header.readUInt32BE(20)]; };

/** A pane on a 2x display: the agent's pictures of its page are in CSS pixels, through each route they take. */
it.skipIf(!executable)('gives an agent CSS-pixel pictures of a page shown at 2x', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gugu-agent-capture-'));
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<title>capture</title><body style="margin:0;height:3000px"><button style="margin:40px">Pick</button>');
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
    const page = await pool.pageFor({ browserId: 'capture', partition: 'persist:gugu-browser-profile', url: `http://127.0.0.1:${address.port}/`, signal: AbortSignal.timeout(15_000) }) as unknown as PageTarget;
    await vi.waitFor(() => expect(page.getTitle()).toBe('capture'), { timeout: 5000 });
    await page.control({ action: 'resize', width: 400, height: 700, scale: 2 });
    await page.hostCommand('Runtime.evaluate', { expression: 'scrollTo(0, 300)' });

    // An agent's own Page.captureScreenshot through its lease, as a task page lends it.
    const protocol = createPageProtocol(page as unknown as WebContents, { ready: Promise.resolve(), capture: params => page.debugger.sendCommand('Page.captureScreenshot', params) });
    try {
      const unclipped = await protocol.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
      expect(size(unclipped.data)).toEqual([400, 700]);
      // The capture reads the viewport in an isolated world: the same one every time, so captures add no contexts.
      const worlds: string[] = [];
      const listen = (_event: unknown, method: string, params: { context?: { name?: string; auxData?: { type?: string } } }) => {
        if (method === 'Runtime.executionContextCreated' && params.context?.auxData?.type === 'isolated') worlds.push(params.context.name ?? '');
      };
      page.debugger.on('message', listen as never);
      await page.debugger.sendCommand('Runtime.enable');
      expect(worlds).toEqual(['gugu-css-pixel-picture']);
      await protocol.send('Page.captureScreenshot', { format: 'png' });
      // The whole page, as CDP's full-page capture asks for it: all 3000 CSS pixels of it, at one pixel each.
      const whole = await protocol.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }) as { data: string };
      expect(size(whole.data)).toEqual([400, 3000]);
      // Clipped by the agent: passed as it asked, so it is what Chrome gives for that clip.
      const clip = { format: 'png', clip: { x: 0, y: 300, width: 100, height: 50, scale: 1 } };
      const clipped = await protocol.send('Page.captureScreenshot', clip) as { data: string };
      const direct = await page.debugger.sendCommand('Page.captureScreenshot', clip) as { data: string };
      expect(size(clipped.data)).toEqual(size(direct.data));
      expect(worlds).toEqual(['gugu-css-pixel-picture']);
      page.debugger.removeListener('message', listen as never);
    } finally { protocol.close('done'); }

    // The picture that goes with a person's comment on the page.
    const annotated = await page.control({ action: 'annotate', query: { x: 0.1, y: 0.05, width: 0.2, height: 0.05 }, capture: true }) as { screenshot?: string };
    expect(size(annotated.screenshot!)).toEqual([400, 700]);
  } finally {
    server.close();
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
