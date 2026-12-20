import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openAntigravityStateView } from './mcp-state-view';

// The product runs in Electron, whose recursive rmSync on Windows deletes what a directory junction points at (45.3.4);
// Node's does not. Here it behaves as it does there. `held` stands for a file another process has open.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const { join } = await import('node:path');
  const unlinkSync = (path: string): void => {
    if (path.endsWith('held')) throw Object.assign(new Error(`EPERM, Permission denied: '${path}'`), { code: 'EPERM' });
    fs.unlinkSync(path);
  };
  const rmSync = (path: string): void => {
    if (!fs.statSync(path).isDirectory()) { unlinkSync(path); return; }
    for (const name of fs.readdirSync(path)) rmSync(join(path, name));
    if (fs.lstatSync(path).isSymbolicLink()) unlinkSync(path); else fs.rmdirSync(path);
  };
  return { ...fs, rmSync, unlinkSync };
});

/** What agy does to a file it rewrites: a new file renamed over the old one. */
function replace(path: string, text: string, at: Date) {
  writeFileSync(`${path}.tmp`, text);
  utimesSync(`${path}.tmp`, at, at);
  renameSync(`${path}.tmp`, path);
}

describe('openAntigravityStateView', () => {
  let home: string;
  let root: string;
  const cli = () => join(root, 'antigravity-cli');
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agy-view-'));
    root = join(home, '.gemini');
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'mcp_config.json'), '{"mcpServers":{}}');
    mkdirSync(join(cli(), 'mcp', 'gugu-mcp'), { recursive: true });
    writeFileSync(join(cli(), 'mcp', 'gugu-mcp', 'session_message.json'), 'shared');
    writeFileSync(join(cli(), 'jetski_state.pbtxt'), 'old');
    utimesSync(join(cli(), 'jetski_state.pbtxt'), new Date(1_000_000), new Date(1_000_000));
  });
  afterEach(async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('keeps a terminal token reference live when the terminal replaces its file', () => {
    const token = 'antigravity-oauth-token';
    const personal = join(home, 'personal');
    writeFileSync(personal, 'one');
    symlinkSync(personal, join(cli(), token), 'file');
    const view = openAntigravityStateView(root);
    replace(personal, 'two', new Date());
    expect(readFileSync(join(view.dir, 'antigravity-cli', token), 'utf8')).toBe('two');
    replace(join(view.dir, 'antigravity-cli', token), 'view-only', new Date(Date.now() + 5000));
    view.release();
    expect(readFileSync(personal, 'utf8')).toBe('two');
    replace(personal, 'three', new Date());
    expect(readFileSync(join(cli(), token), 'utf8')).toBe('three');
  });

  it('gives the process its own MCP state and shares everything else', () => {
    const view = openAntigravityStateView(root);
    expect(readdirSync(join(view.dir, 'antigravity-cli', 'mcp'))).toEqual([]);
    writeFileSync(join(view.dir, 'antigravity-cli', 'mcp', 'own.json'), 'mine');
    expect(existsSync(join(cli(), 'mcp', 'own.json'))).toBe(false);
    expect(readFileSync(join(view.dir, 'config', 'mcp_config.json'), 'utf8')).toBe('{"mcpServers":{}}');
    // A conversation begun in the view is in the shared store at once.
    writeFileSync(join(view.dir, 'antigravity-cli', 'conversations', 'c.db'), 'conversation');
    expect(readFileSync(join(cli(), 'conversations', 'c.db'), 'utf8')).toBe('conversation');
    view.release();
    expect(existsSync(view.dir)).toBe(false);
    expect(readFileSync(join(cli(), 'mcp', 'gugu-mcp', 'session_message.json'), 'utf8')).toBe('shared');
  });

  it('removes its links and nothing they point at', () => {
    mkdirSync(join(root, 'skills', 'mine'), { recursive: true });
    writeFileSync(join(root, 'skills', 'mine', 'SKILL.md'), 'skill');
    const view = openAntigravityStateView(root);
    writeFileSync(join(view.dir, 'antigravity-cli', 'conversations', 'c.db'), 'conversation');
    writeFileSync(join(view.dir, 'antigravity-cli', 'brain', 'plan.md'), 'plan');
    view.release();
    const gone = join(home, '.gemini-views', '2147483646-dead0000');
    mkdirSync(join(gone, 'antigravity-cli'), { recursive: true });
    symlinkSync(join(cli(), 'brain'), join(gone, 'antigravity-cli', 'brain'));
    symlinkSync(join(root, 'skills'), join(gone, 'skills'));
    openAntigravityStateView(root).release();
    expect(readdirSync(join(home, '.gemini-views'))).toEqual([]);
    expect(readFileSync(join(cli(), 'conversations', 'c.db'), 'utf8')).toBe('conversation');
    expect(readFileSync(join(cli(), 'brain', 'plan.md'), 'utf8')).toBe('plan');
    expect(readFileSync(join(root, 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe('skill');
    expect(existsSync(join(root, 'config', 'mcp_config.json'))).toBe(true);
  });

  it('opens and releases while a file in a view is still open elsewhere', () => {
    const gone = join(home, '.gemini-views', '2147483646-dead0000');
    mkdirSync(join(gone, 'antigravity-cli', 'mcp'), { recursive: true });
    writeFileSync(join(gone, 'antigravity-cli', 'mcp', 'held'), '');
    const view = openAntigravityStateView(root);
    writeFileSync(join(view.dir, 'antigravity-cli', 'mcp', 'held'), '');
    expect(() => view.release()).not.toThrow();
    expect(existsSync(gone)).toBe(true);
  });

  it('moves back what agy replaced or created, the newest copy winning', () => {
    const a = openAntigravityStateView(root);
    const b = openAntigravityStateView(root);
    replace(join(a.dir, 'antigravity-cli', 'jetski_state.pbtxt'), 'from a', new Date(2_000_000));
    replace(join(b.dir, 'antigravity-cli', 'jetski_state.pbtxt'), 'from b', new Date(3_000_000));
    writeFileSync(join(a.dir, 'antigravity-cli', 'installation_id'), 'id-a');
    b.release();
    a.release();
    expect(readFileSync(join(cli(), 'jetski_state.pbtxt'), 'utf8')).toBe('from b');
    expect(readFileSync(join(cli(), 'installation_id'), 'utf8')).toBe('id-a');
  });

  it('collects the views of processes that are gone when the next one opens', () => {
    const views = join(home, '.gemini-views');
    const gone = join(views, '2147483646-dead0000');
    mkdirSync(join(gone, 'antigravity-cli', 'mcp'), { recursive: true });
    writeFileSync(join(gone, 'antigravity-cli', 'installation_id'), 'from a killed app');
    const live = openAntigravityStateView(root);
    expect(existsSync(gone)).toBe(false);
    expect(readFileSync(join(cli(), 'installation_id'), 'utf8')).toBe('from a killed app');
    // This process is alive: its own open view stays.
    openAntigravityStateView(root).release();
    expect(existsSync(live.dir)).toBe(true);
    live.release();
  });
});
