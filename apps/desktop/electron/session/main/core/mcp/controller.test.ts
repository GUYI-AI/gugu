import { beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  getSessions: vi.fn(),
  peek: vi.fn(),
  read: vi.fn(),
  listForAgent: vi.fn(),
}));
vi.mock('@gugu/session-plugins/agents', () => ({ pluginRegistry: { get: () => undefined } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn() } }));
vi.mock('@shared/lib/ipc/rpc', () => ({ createRPCController: (controller: unknown) => controller }));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: fake.getSessions }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ peekAcpWorkerClient: fake.peek }));
vi.mock('./services/McpService', () => ({ mcpService: { listForAgent: fake.listForAgent } }));
import { createMcpController } from './controller';

const controller = createMcpController(id => ({ id, name: id }));

beforeEach(() => {
  vi.resetAllMocks();
  fake.getSessions.mockResolvedValue([{ id: 'fixture', providerId: 'codex', mcpSessionServers: ['fixture-docs'] }]);
  fake.listForAgent.mockResolvedValue([{ name: 'fixture-docs' }]);
  fake.peek.mockResolvedValue({ readSessionMcpStatus: fake.read });
});

it('keeps launch configuration separate from the one ready Codex answer', async () => {
  fake.read.mockResolvedValue({ kind: 'ready', truncated: false, servers: [
    { name: 'fixture-docs', runtimeStatus: 'failed', authStatus: 'oAuth' },
  ] });
  expect(await controller.sessionPanel('fixture')).toMatchObject({ success: true, data: {
    servers: expect.arrayContaining([{ name: 'fixture-docs', enabled: true }]),
    liveMcp: { kind: 'ready', servers: [{ name: 'fixture-docs', runtimeStatus: 'failed', authStatus: 'oAuth' }] },
  } });
  expect(fake.peek).toHaveBeenCalledOnce();
  expect(fake.read).toHaveBeenCalledExactlyOnceWith({ sessionId: 'fixture' });
});

it('does not ask or imply a connection for an invisible session, unsupported provider, or absent worker', async () => {
  expect(await controller.sessionPanel('other')).toMatchObject({ success: false });
  fake.getSessions.mockResolvedValueOnce([{ id: 'fixture', providerId: 'claude' }]);
  expect(await controller.sessionPanel('fixture')).toMatchObject({ success: true, data: { liveMcp: { kind: 'unsupported' } } });
  expect(fake.peek).not.toHaveBeenCalled();
  fake.peek.mockResolvedValueOnce(null);
  expect(await controller.sessionPanel('fixture')).toMatchObject({ success: true, data: { liveMcp: { kind: 'not-running' } } });
  expect(fake.read).not.toHaveBeenCalled();
});
