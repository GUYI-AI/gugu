/**
 * An approval shows what it would touch — the file, the command — with the harness's explanation beside it, on the
 * computer (the runtime's request) and on the phone (the host's settlement of the same request).
 */
import { permissionDescription, type AcpPermissionRequest } from '@gugu/session-core/acp/client';
import { permissionToPendingRequest } from '@gugu/session-core/session-record/live-requests';
import { describe, expect, it } from 'vitest';
import { toComposerPermission } from './composer-permission';

const translate = (key: string, values?: Record<string, string | number>) => (values ? `${key} ${Object.values(values).join(' ')}` : key);
const options = [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: 'r', name: 'Reject', kind: 'reject_once' }];
const call = (kind: string, toolName: string, extra: object) =>
  ({ kind, id: 'i', toolCallId: 'c', toolName, title: `${toolName} call`, status: 'running', ...extra });

/** The card as each end builds it from one request. */
function cards(request: AcpPermissionRequest) {
  const shared = { requestId: request.requestId, toolCallId: 'c', waitKind: 'approval' as const, options };
  const desktop = toComposerPermission({
    ...shared, title: request.title!, description: permissionDescription(request), toolCall: request.toolCall, subject: request.subject,
  }, translate)!;
  const { itemId: _itemId, kind: _kind, origin: _origin, ...settled } = permissionToPendingRequest(request);
  const phone = toComposerPermission({ ...shared, ...settled, options }, translate)!;
  return { desktop, phone };
}

const shown = ({ title, about, description, detail }: ReturnType<typeof cards>['desktop']) => ({ title, about, description, detail });

describe('what an approval would touch', () => {
  it('names the file a read asks for, with its whole path under the reason', () => {
    const path = `/Users/someone/${'a-rather-long-folder-name/'.repeat(14)}hosts`;
    const { desktop, phone } = cards({
      requestId: 'q', title: `Read ${path}`, description: 'Reason: Path is outside allowed working directories', options,
      toolCall: call('read-tool-call', 'Read', { path }) as never,
    });
    const expected = {
      title: 'composer.approvalReadFile hosts', about: 'read',
      description: 'Path is outside allowed working directories', detail: path,
    };
    expect(shown(desktop)).toEqual(expected);
    expect(shown(phone)).toEqual(expected);
  });

  // A client released before reads had cards looks `about` up in a table that has no `read`.
  it('tells an older client nothing it does not know about a read', () => {
    const sent = permissionToPendingRequest({
      requestId: 'q', title: 'Read /etc/hosts', options,
      toolCall: call('read-tool-call', 'Read', { path: '/etc/hosts' }) as never,
    });
    expect(sent).not.toHaveProperty('about');
    expect(sent).not.toHaveProperty('files');
    expect(sent.readFiles).toEqual(['/etc/hosts']);
  });

  it('keeps the command in view when the harness explains why it asks', () => {
    const { desktop, phone } = cards({
      requestId: 'q', title: 'rm -rf build', description: 'Reason: Command modifies files', options,
      toolCall: call('execute-tool-call', 'Bash', { command: 'rm -rf build' }) as never,
    });
    const expected = { title: 'composer.approvalRunCommand', about: 'command', description: 'Command modifies files', detail: 'rm -rf build' };
    expect(shown(desktop)).toEqual(expected);
    expect(shown(phone)).toEqual(expected);
  });

  it('does not say the command and folder again in the explanation', () => {
    const { phone } = cards({
      requestId: 'q', title: 'Command', description: 'Network access is needed', options,
      subject: { type: 'command', command: 'curl example.com', cwd: '/work/project' },
      toolCall: call('execute-tool-call', 'shell', { command: 'curl example.com' }) as never,
    });
    expect([phone.description, phone.detail]).toEqual(['Network access is needed', 'curl example.com']);
  });
});
