import { decodePermissionRequest } from '@gugu/session-core/acp';
import type { AcpClientFactory, AcpPermissionParams } from '@gugu/session-core/agents/plugins';

const TOOL_KINDS: Readonly<Record<string, string>> = { bash: 'execute', read: 'read', edit: 'edit', write: 'edit' };

type PiInput = { command?: unknown; path?: unknown; content?: unknown; edits?: { oldText: string; newText: string }[] };

/** What a file tool is about to change, as the diffs every approval card draws. */
function changes(tool: string, { path, content, edits }: PiInput) {
  if (tool === 'write') return [{ type: 'diff', path, oldText: null, newText: String(content ?? '') }];
  if (tool === 'edit') return (edits ?? []).map(({ oldText, newText }) => ({ type: 'diff', path, oldText, newText }));
  return undefined;
}

/**
 * Gugu's extension asks before a tool through `ctx.ui.confirm` (./plugin-file.ts), which `pi-acp` turns into a request
 * about a dialog: `rawInput {method: 'confirm', title: <tool>, message: <the call as JSON>}`. Read back as a request
 * about the call itself, so its card, and the answer kept on the call's row, are the ones every other agent has.
 * Another extension's own question stays as it came.
 */
function aboutTheCall(params: AcpPermissionParams): AcpPermissionParams {
  let asked: { toolCallId?: unknown; input?: PiInput } | null;
  const tool = params.toolCall?.title;
  try {
    asked = JSON.parse(JSON.parse(params.toolCall?.rawInput ?? 'null').message) as typeof asked;
  } catch {
    return params;
  }
  if (!tool || typeof asked?.toolCallId !== 'string' || !asked.input) return params;
  const { input, toolCallId } = asked;
  const content = changes(tool, input);
  return decodePermissionRequest({
    ...params,
    subject: undefined,
    toolCall: {
      toolCallId, name: tool, title: typeof input.command === 'string' ? input.command : tool, kind: TOOL_KINDS[tool] ?? 'other',
      status: 'pending', rawInput: input,
      ...(typeof input.path === 'string' ? { locations: [{ path: input.path }] } : {}),
      ...(content ? { content } : {}),
    },
  });
}

export function withPiToolApprovals(toClient: AcpClientFactory): AcpClientFactory {
  return (agent) => {
    const client = toClient(agent);
    return { ...client, requestPermission: (params) => client.requestPermission(aboutTheCall(params)) };
  };
}
