import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { runInNewContext } from 'node:vm';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpPermissionParams } from '@gugu/session-core/agents/plugins';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPiToolApprovals } from './approval';
import { PI_EXTENSION_CONTENT } from './plugin-file';

type ToolCall = { toolName: string; toolCallId: string; input: Record<string, unknown> };
type OnToolCall = (event: ToolCall, ctx: unknown) => Promise<{ block: boolean } | undefined>;

/** What the host is asked for a dialog, in the frame `pi-acp` 1.3.0 sends for `ctx.ui.confirm(title, message)`. */
function hostAsked(title: string, message: string) {
  const asked: AcpPermissionParams[] = [];
  const client = withPiToolApprovals(() => ({
    requestPermission: (params: AcpPermissionParams) => { asked.push(params); return { outcome: { outcome: 'cancelled' } }; },
  }) as never)({} as never);
  const sent = decodePermissionRequest({
    sessionId: 's', options: [],
    toolCall: { toolCallId: 'pi-ui-1', title, kind: 'other', status: 'pending', rawInput: { method: 'confirm', title, message } },
  });
  void client.requestPermission(sent);
  return { sent, got: asked[0]! };
}

/** Runs the file Pi gets, set to ask, and returns what the host is asked about this call; undefined when it just runs. */
async function askedAbout(event: ToolCall, cwd = '/work', servers: unknown[] = []) {
  const handlers = new Map<string, OnToolCall>();
  const env = { GUGU_PI_AUTONOMY: 'approval-required', GUGU_PI_MCP_SERVERS: JSON.stringify(servers) };
  const context = { process: { env, once: () => {} }, realpath, resolve, sep, extension: undefined as unknown as (pi: unknown) => void };
  const source = stripTypeScriptTypes(PI_EXTENSION_CONTENT).replace(/^import .*$/gm, '').replace('export default', 'extension =');
  runInNewContext(source, context);
  const registered: Record<string, unknown> = {};
  context.extension({
    on: (name: string, handler: OnToolCall) => handlers.set(name, handler),
    registerMcpServer: (name: string, config: unknown) => { registered[name] = config; },
  });
  expect(JSON.stringify(registered)).not.toContain('fromGugu');
  let toolCall: AcpPermissionParams['toolCall'];
  const confirm = async (title: string, message: string) => { toolCall = hostAsked(title, message).got.toolCall; return false; };
  const result = await handlers.get('tool_call')!(event, { cwd, ui: { confirm } });
  expect(result).toEqual(toolCall ? expect.objectContaining({ block: true }) : undefined);
  return toolCall!;
}

describe('a Pi approval is about the call it holds', () => {
  it('a command', async () => {
    const command = 'touch a.txt\ntouch b.txt';
    const toolCall = await askedAbout({ toolName: 'bash', toolCallId: 'call-1', input: { command, timeout: 5 } });
    expect(toolCall).toMatchObject({ toolCallId: 'call-1', toolName: 'bash', toolKind: 'execute', title: command });
    expect(JSON.parse(toolCall.rawInput!)).toEqual({ command, timeout: 5 });
  });

  it.each([
    ['write', { path: 'a.txt', content: 'hello' }, ['+hello']],
    ['edit', { path: 'a.txt', edits: [{ oldText: 'x', newText: 'y' }, { oldText: 'p', newText: 'q' }] }, ['-x', '+y', '-p', '+q']],
  ])('a file change: %s', async (toolName, input, lines) => {
    const toolCall = await askedAbout({ toolName, toolCallId: 'call-1', input });
    expect(toolCall).toMatchObject({ toolCallId: 'call-1', toolKind: 'edit', locations: [{ path: 'a.txt' }] });
    const patches = toolCall.contentBlocks!.map((block) => (block as unknown as { patch: { text: string } }).patch.text).join('');
    expect(patches.split('\n').filter((line) => /^[-+][^-+]/.test(line))).toEqual(lines);
  });

  it('a read, and a tool Gugu does not know', async () => {
    expect(await askedAbout({ toolName: 'read', toolCallId: 'call-1', input: { path: '/etc/a.txt' } })).toMatchObject({ toolKind: 'read', locations: [{ path: '/etc/a.txt' }] });
    expect(await askedAbout({ toolName: 'lookup', toolCallId: 'call-1', input: { id: 7 } })).toMatchObject({ toolKind: 'other', title: 'lookup' });
  });

  it('leaves another extension\'s question as it came', () => {
    for (const message of ['Overwrite the file?', '{"id":7}', 'null']) {
      const { sent, got } = hostAsked('Question', message);
      expect(got).toBe(sent);
    }
  });
});

describe('what Pi runs without asking when it is set to ask, as Claude Code does', () => {
  let folder: string;
  let outside: string;
  beforeAll(() => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-approval-')));
    folder = join(root, 'work');
    outside = join(root, 'work-other');
    for (const dir of [folder, outside, join(folder, 'src'), join(folder, '~')]) mkdirSync(dir);
    for (const file of [join(folder, 'a.txt'), join(outside, 'b.txt'), join(folder, '~', 'c.txt')]) writeFileSync(file, '');
    symlinkSync(outside, join(folder, 'link'));
    symlinkSync(folder, join(root, 'work-link'));
  });
  afterAll(() => rmSync(resolve(folder, '..'), { recursive: true }));
  const asks = async (toolName: string, input: Record<string, unknown> = {}, cwd = folder, servers?: unknown[]) =>
    !!(await askedAbout({ toolName, toolCallId: 'call-1', input }, cwd, servers));

  it('reads, lists and searches in its own folder', async () => {
    for (const path of ['a.txt', './src/../a.txt', join(folder, 'a.txt')]) expect(await asks('read', { path }), path).toBe(false);
    for (const tool of ['ls', 'grep', 'find']) {
      expect(await asks(tool), tool).toBe(false);
      expect(await asks(tool, { path: 'src' }), tool).toBe(false);
    }
    // The folder itself may be opened through a link.
    expect(await asks('read', { path: 'a.txt' }, resolve(folder, '..', 'work-link'))).toBe(false);
  });

  it('asks for a place outside it, however it is written, and for one it cannot find', async () => {
    const paths = ['..', '../work-other/b.txt', join(outside, 'b.txt'), 'link', 'link/b.txt', '~/c.txt', '@a.txt', `file://${folder}/a.txt`, 'src/\u00a0', 'missing.txt'];
    for (const tool of ['read', 'ls', 'grep', 'find']) for (const path of paths) expect(await asks(tool, { path }), `${tool} ${path}`).toBe(true);
  });

  it('uses the tools of Gugu\'s servers, and asks for every other tool', async () => {
    const servers = [{ name: 'gugu', fromGugu: true }, { name: 'browser-use', fromGugu: true }, { name: 'mine', fromGugu: false }, { name: 'gugu__x', fromGugu: false }];
    for (const tool of ['mcp__gugu__message_send', 'mcp__browser_use__open', 'tool_search']) expect(await asks(tool, {}, folder, servers), tool).toBe(false);
    for (const tool of ['mcp__mine__run', 'mcp__gugu2__run', 'mcp__gugu__x__run', 'gugu', 'bash', 'write', 'edit', 'lookup', 'codemode']) expect(await asks(tool, { path: 'a.txt' }, folder, servers), tool).toBe(true);
  });
});
