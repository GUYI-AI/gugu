import { beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  getSessions: vi.fn(),
  peek: vi.fn(),
  read: vi.fn(),
  listForAgent: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('@gugu/session-plugins/agents', () => ({ pluginRegistry: { get: () => undefined } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: fake.warn } }));
vi.mock('@shared/lib/ipc/rpc', () => ({ createRPCController: (controller: unknown) => controller }));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: fake.getSessions }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ peekAcpWorkerClient: fake.peek }));
vi.mock('./services/McpService', () => ({ mcpService: { listForAgent: fake.listForAgent } }));
import { createMcpController } from './controller';

const controller = createMcpController(id => ({ id, name: id }));

beforeEach(() => {
  vi.resetAllMocks();
  fake.getSessions.mockResolvedValue([{ id: 'fixture', providerId: 'codex', runtime: 'acp', mcpSessionServers: ['fixture-docs'] }]);
  fake.listForAgent.mockResolvedValue([{ name: 'fixture-docs' }]);
  fake.peek.mockResolvedValue({ readSessionMcpStatus: fake.read });
});

it('advertises live support alongside unchanged controls before the live query answers', async () => {
  const begun = Promise.withResolvers<void>();
  const live = Promise.withResolvers<unknown>();
  fake.read.mockImplementation(() => { begun.resolve(); return live.promise; });
  const status = controller.sessionMcpStatus('fixture');
  await begun.promise;
  expect(await controller.sessionPanel('fixture')).toEqual({ success: true, data: {
    servers: [{ name: 'gugu', wireKey: 'gugu', enabled: true, readOnly: true }, { name: 'fixture-docs', wireKey: 'fixture-docs', enabled: true }],
    skills: [], dialect: null, granularity: 'per-server', toggleSupported: false, providerId: 'codex', liveStatusSupported: true,
  } });
  expect(fake.peek).toHaveBeenCalledOnce();
  expect(fake.read).toHaveBeenCalledExactlyOnceWith({ sessionId: 'fixture' });
  const answer = { kind: 'ready', truncated: false, servers: [
    { name: 'fixture-docs', runtimeStatus: 'failed', authStatus: 'oAuth' },
  ] };
  live.resolve(answer);
  expect(await status).toEqual(answer);
});

it('uses provider configuration keys for injected rows without changing user-authored keys', async () => {
  fake.getSessions.mockResolvedValueOnce([{
    id: 'fixture', providerId: 'codex', runtime: 'acp', mcpSessionServers: ['fixture-docs'],
    mcpSessionExtensions: { servers: [{ name: 'extension-docs!', extensionId: 'e' }], skills: [] },
    mcpSessionLibrary: { delivered: ['library-docs!'], leftOut: [] },
  }]);
  expect(await controller.sessionPanel('fixture')).toMatchObject({ data: { servers: [
    { name: 'gugu', wireKey: 'gugu' },
    { name: 'extension-docs!', wireKey: 'extension_docs_' },
    { name: 'library-docs!', wireKey: 'library_docs_' },
    { name: 'fixture-docs', wireKey: 'fixture-docs' },
  ] } });
});

it('never consults the runtime for the legacy panel or a live read of an invisible / unsupported session', async () => {
  expect(await controller.sessionPanel('fixture')).toMatchObject({ success: true });
  expect(await controller.sessionPanel('other')).toMatchObject({ success: false });
  expect(await controller.sessionMcpStatus('other')).toEqual({ kind: 'unavailable' });
  fake.getSessions.mockResolvedValueOnce([{ id: 'fixture', providerId: 'claude', runtime: 'acp' }]);
  expect(await controller.sessionMcpStatus('fixture')).toEqual({ kind: 'unsupported' });
  expect(fake.peek).not.toHaveBeenCalled();
  fake.peek.mockResolvedValueOnce(null);
  expect(await controller.sessionMcpStatus('fixture')).toEqual({ kind: 'not-running' });
  expect(fake.read).not.toHaveBeenCalled();
});

it('switches the same Codex session from chat to terminal and back without consulting a terminal worker', async () => {
  const session = { id: 'fixture', providerId: 'codex', runtime: 'acp' };
  fake.getSessions.mockResolvedValue([session]);
  const ready = { kind: 'ready', servers: [], truncated: false };
  fake.read.mockResolvedValue(ready);
  expect(await controller.sessionMcpStatus(session.id)).toEqual(ready);
  session.runtime = 'pty';
  expect(await controller.sessionPanel(session.id)).toMatchObject({ success: true, data: { liveStatusSupported: false } });
  fake.peek.mockResolvedValue(null);
  expect(await controller.sessionMcpStatus(session.id)).toEqual({ kind: 'unsupported' });
  expect(fake.peek).toHaveBeenCalledOnce();
  session.runtime = 'acp';
  fake.peek.mockResolvedValue({ readSessionMcpStatus: fake.read });
  expect(await controller.sessionMcpStatus(session.id)).toEqual(ready);
  expect(fake.read).toHaveBeenCalledTimes(2);
});

it.each(['timeout', 'unavailable'])('keeps the live %s state outside the legacy panel', async (kind) => {
  fake.read.mockResolvedValueOnce({ kind });
  expect(await controller.sessionMcpStatus('fixture')).toEqual({ kind });
  expect(await controller.sessionPanel('fixture')).toMatchObject({ success: true });
  expect(fake.read).toHaveBeenCalledOnce();
});

it('keeps the status unavailable and logs only stable error metadata', async () => {
  const error = Object.assign(new TypeError('synthetic internal /sensitive/path'), { code: 'EIO' });
  fake.getSessions.mockRejectedValueOnce(error);
  expect(await controller.sessionMcpStatus('fixture')).toEqual({ kind: 'unavailable' });
  expect(fake.warn).toHaveBeenCalledExactlyOnceWith('Failed to read live MCP session status', { name: 'TypeError', code: 'EIO' });
  expect(fake.peek).not.toHaveBeenCalled();
});
