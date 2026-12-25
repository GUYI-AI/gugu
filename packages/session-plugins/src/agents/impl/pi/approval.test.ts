import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpPermissionParams } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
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

/** Runs the file Pi gets, asking before each tool, and returns what the host is asked about this call. */
async function askedAbout(event: ToolCall) {
  const handlers = new Map<string, OnToolCall>();
  const context = { process: { env: { GUGU_PI_AUTONOMY: 'approval-required' }, once: () => {} }, extension: undefined as unknown as (pi: unknown) => void };
  runInNewContext(stripTypeScriptTypes(PI_EXTENSION_CONTENT).replace('export default', 'extension ='), context);
  context.extension({ on: (name: string, handler: OnToolCall) => handlers.set(name, handler) });
  let toolCall: AcpPermissionParams['toolCall'];
  const confirm = async (title: string, message: string) => { toolCall = hostAsked(title, message).got.toolCall; return false; };
  expect(await handlers.get('tool_call')!(event, { ui: { confirm } })).toMatchObject({ block: true });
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
    expect(await askedAbout({ toolName: 'read', toolCallId: 'call-1', input: { path: 'a.txt' } })).toMatchObject({ toolKind: 'read', locations: [{ path: 'a.txt' }] });
    expect(await askedAbout({ toolName: 'lookup', toolCallId: 'call-1', input: { id: 7 } })).toMatchObject({ toolKind: 'other', title: 'lookup' });
  });

  it('leaves another extension\'s question as it came', () => {
    for (const message of ['Overwrite the file?', '{"id":7}', 'null']) {
      const { sent, got } = hostAsked('Question', message);
      expect(got).toBe(sent);
    }
  });
});
