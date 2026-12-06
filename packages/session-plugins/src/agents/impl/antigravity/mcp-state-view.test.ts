import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openAntigravityStateView } from './mcp-state-view';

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
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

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
