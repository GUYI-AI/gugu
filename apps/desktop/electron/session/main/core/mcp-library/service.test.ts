import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('@main/db/kv', () => ({
  KV: class {
    constructor(private readonly namespace: string) {}
    async get(key: string) {
      return store.get(`${this.namespace}:${key}`) ?? null;
    }
    async setOrThrow(key: string, value: unknown) {
      store.set(`${this.namespace}:${key}`, structuredClone(value));
    }
  },
}));
vi.mock('@main/worker-manifest', () => ({ guguMcpStdioRelayEntryPath: () => '/app/dist-electron/runtime/gugu-mcp-stdio-relay.mjs' }));
vi.mock('@main/core/secrets/encrypted-app-secrets-store', () => ({ encryptedAppSecretsStore: {} }));
const listForAgent = vi.fn();
vi.mock('../mcp/services/McpService', () => ({ mcpService: { listForAgent: (...args: unknown[]) => listForAgent(...args) } }));
const checkLibraryMcp = vi.fn();
vi.mock('./check', () => ({ checkLibraryMcp: (...args: unknown[]) => checkLibraryMcp(...args) }));

const runtime = { dockerState: vi.fn(), hasOwnRuntime: vi.fn(), installRuntime: vi.fn() };
vi.mock('./runtime', () => ({
  ...runtime,
  runtimeOf: (command?: string) => (command === 'npx' ? 'node' : command === 'uvx' ? 'uv' : null),
}));

const { McpLibraryService, planLibraryMcpDelivery } = await import('./service');

const echo = (name: string, enabledByDefault = true) =>
  ({ name, transport: 'stdio' as const, command: 'node', args: ['echo.mjs', name], enabledByDefault });

describe('McpLibraryService', () => {
  let service: InstanceType<typeof McpLibraryService>;
  beforeEach(() => {
    store.clear();
    listForAgent.mockReset();
    checkLibraryMcp.mockReset();
    Object.values(runtime).forEach((mock) => mock.mockReset());
    service = new McpLibraryService();
  });

  const pkg = { name: 'docs', transport: 'stdio' as const, command: 'npx', args: ['-y', 'docs-mcp'], enabledByDefault: true };
  const started = { status: 'ok', at: 't', tools: [{ name: 'search' }] };

  it('安装:自己有能用的环境就照原命令,起得来才进列表', async () => {
    runtime.hasOwnRuntime.mockResolvedValue(true);
    checkLibraryMcp.mockResolvedValue(started);
    expect(await service.install(pkg)).toEqual({ status: 'ok' });
    expect(runtime.installRuntime).not.toHaveBeenCalled();
    expect(await service.list()).toEqual([{ ...pkg, check: started }]);
  });

  it('安装:电脑上没有就装一份,命令指到咕咕的启动器,检测用的也是它', async () => {
    runtime.hasOwnRuntime.mockResolvedValue(false);
    runtime.installRuntime.mockResolvedValue('/home/a/.gugu/agents/connector-bin/npx');
    checkLibraryMcp.mockResolvedValue(started);
    await service.install(pkg);
    expect(runtime.installRuntime).toHaveBeenCalledWith('node', expect.any(Function));
    expect(checkLibraryMcp.mock.calls[0]![0]).toMatchObject({ command: '/home/a/.gugu/agents/connector-bin/npx', args: pkg.args });
    expect((await service.list())[0]!.command).toBe('/home/a/.gugu/agents/connector-bin/npx');
  });

  it('安装:哪一步没成就停在哪,列表里不留东西', async () => {
    runtime.hasOwnRuntime.mockResolvedValue(false);
    runtime.installRuntime.mockRejectedValue(new Error('no network'));
    expect(await service.install(pkg)).toEqual({ status: 'runtime-failed', runtime: 'node', error: 'no network' });
    expect(checkLibraryMcp).not.toHaveBeenCalled();

    runtime.hasOwnRuntime.mockResolvedValue(true);
    checkLibraryMcp.mockResolvedValue({ status: 'failed', at: 't', tools: [], failure: { kind: 'exited', code: 1 } });
    expect(await service.install(pkg)).toEqual({ status: 'failed', failure: { kind: 'exited', code: 1 } });

    runtime.dockerState.mockResolvedValue('stopped');
    expect(await service.install({ ...pkg, command: 'docker', args: ['run', 'x'] })).toEqual({ status: 'needs-docker', installed: true });
    expect(await service.list()).toEqual([]);
  });

  it('安装:中途问得到走到哪一步,装完就没有了', async () => {
    runtime.hasOwnRuntime.mockResolvedValue(false);
    const seen: unknown[] = [];
    runtime.installRuntime.mockImplementation(async (_kind: string, report: (progress: unknown) => void) => {
      seen.push(service.installProgress('docs'));
      report({ step: 'runtime', receivedBytes: 1, totalBytes: 2 });
      seen.push(service.installProgress('docs'));
      return '/bin/npx';
    });
    checkLibraryMcp.mockImplementation(async () => {
      seen.push(service.installProgress('docs'));
      return started;
    });
    await service.install(pkg);
    expect(seen).toEqual([{ step: 'runtime' }, { step: 'runtime', receivedBytes: 1, totalBytes: 2 }, { step: 'connect' }]);
    expect(service.installProgress('docs')).toBeNull();
  });

  it('安装:同一个装着的时候又来一次,只装一遍、两边拿同一个结果;填得不一样的不接', async () => {
    runtime.hasOwnRuntime.mockResolvedValue(true);
    const finish: Array<(check: typeof started) => void> = [];
    checkLibraryMcp.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
    const first = service.install(pkg);
    const second = service.install(pkg);
    const other = expect(service.install({ ...pkg, env: { KEY: 'other' } })).rejects.toThrow('already being installed');
    await vi.waitFor(() => expect(checkLibraryMcp).toHaveBeenCalled());
    finish.forEach((resolve) => resolve(started));
    await other;
    expect(await Promise.all([first, second])).toEqual([{ status: 'ok' }, { status: 'ok' }]);
    expect(checkLibraryMcp).toHaveBeenCalledTimes(1);
  });

  it('加、改、删、默认启用;同名的整批不加', async () => {
    await service.add([echo('a'), echo('b', false)]);
    await expect(service.add([echo('c'), echo('a')])).rejects.toThrow(/already in the library: a/);
    expect((await service.list()).map((server) => server.name)).toEqual(['a', 'b']);

    await service.setEnabledByDefault('b', true);
    await service.update({ ...echo('a'), args: ['echo.mjs', 'changed'] });
    await service.remove('b');
    expect(await service.list()).toEqual([{ ...echo('a'), args: ['echo.mjs', 'changed'] }]);
    await expect(service.remove('nope')).rejects.toThrow(/not in the library/);
  });

  it('撞名的不收:保留名(咕咕自己每条任务都送的)、名字只差标点、同一个 URL', async () => {
    await expect(service.add([echo('gugu')])).rejects.toThrow(/reserved-name/);
    await service.add([echo('a-b'), { name: 'remote', transport: 'http', url: 'https://x.test/mcp', enabledByDefault: true }]);
    await expect(service.add([echo('a_b')])).rejects.toThrow(/same-env-suffix with 'a-b'/);
    await expect(service.add([{ name: 'remote-2', transport: 'http', url: 'https://x.test/mcp', enabledByDefault: true }])).rejects.toThrow(/same-url with 'remote'/);
    expect((await service.list()).map((server) => server.name)).toEqual(['a-b', 'remote']);
  });

  it('检测结果记回那条记录;改了配置,旧的检测结果就去掉', async () => {
    await service.add([echo('a')]);
    checkLibraryMcp.mockResolvedValue({ status: 'ok', at: 't', tools: [{ name: 'x' }] });
    await service.check('a');
    expect((await service.list())[0]!.check).toEqual({ status: 'ok', at: 't', tools: [{ name: 'x' }] });

    await service.update({ ...echo('a'), command: 'deno' });
    expect((await service.list())[0]!.check).toBeUndefined();
  });

  it('检测跑着的时候那台被改了:结果不记回去(那是另一份配置的读数)', async () => {
    await service.add([echo('a')]);
    checkLibraryMcp.mockImplementation(async () => {
      await service.update({ ...echo('a'), command: 'deno' });
      return { status: 'ok', at: 't', tools: [] };
    });
    await service.check('a');
    expect((await service.list())[0]!.check).toBeUndefined();
  });

  it('存着的读不懂就抛,❌ 当成空表(下一次保存会把列表整个盖掉)', async () => {
    store.set('mcp-library:servers', [{ name: 'broken', transport: 'stdio', enabledByDefault: true }]);
    await expect(service.list()).rejects.toThrow();
  });

  it('各家自己的那几台:用户级配置里的,咕咕自己写进去的不算;检测照那份配置起、不记下来', async () => {
    listForAgent.mockImplementation(async (providerId: string) => providerId === 'claude'
      ? [
          { name: 'context7', transport: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'], providers: ['claude'] },
          { name: 'gugu', transport: 'http', url: 'http://127.0.0.1:1/mcp', providers: ['claude'] },
        ]
      : [{ name: 'relayed', transport: 'stdio', command: '/app/gugu', args: ['/old/path/gugu-mcp-stdio-relay.mjs'], providers: ['antigravity'] }]);
    expect(await service.harnessServers(['claude', 'antigravity'])).toEqual([
      { providerId: 'claude', server: { name: 'context7', transport: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'] } },
    ]);
    checkLibraryMcp.mockResolvedValue({ status: 'ok', at: 't', tools: [] });
    await service.checkHarnessServer('claude', 'context7');
    expect(checkLibraryMcp).toHaveBeenCalledWith(expect.objectContaining({ name: 'context7', command: 'npx' }));
    expect(store.get('mcp-library:servers')).toBeUndefined();
    await expect(service.checkHarnessServer('claude', 'gugu')).rejects.toThrow(/not in claude's own config/);
  });

  it('按名字取一条任务选中的那几台;列表里没有了的原样报回来', async () => {
    await service.add([echo('a'), echo('b')]);
    expect(await service.selected(['b', 'gone'])).toEqual({ servers: [echo('b')], missing: ['gone'] });
  });
});

describe('planLibraryMcpDelivery —— 勾了的那几台哪几台送、哪几台为什么留在外面', () => {
  const lib = [echo('a'), { name: 'h', transport: 'http' as const, url: 'https://x.test/mcp', enabledByDefault: true }, echo('mine')];
  it('这条腿收不到:一台都不送,每台写「收不到」;资源库里已删的写「已删」', () => {
    expect(planLibraryMcpDelivery({ servers: lib, missing: ['gone'], delivery: { channel: false }, own: new Set() })).toEqual({
      servers: [],
      leftOut: [{ name: 'gone', reason: 'missing' }, { name: 'a', reason: 'no-channel' }, { name: 'h', reason: 'no-channel' }, { name: 'mine', reason: 'no-channel' }],
    });
  });
  it('只收 http:stdio 那几台写「只收 http」;这一家自己有同名的写「让给它自己的」', () => {
    expect(planLibraryMcpDelivery({ servers: lib, missing: [], delivery: { channel: true, transports: ['http'] }, own: new Set(['mine']) })).toEqual({
      servers: [lib[1]],
      leftOut: [{ name: 'a', reason: 'no-stdio' }, { name: 'mine', reason: 'no-stdio' }],
    });
    expect(planLibraryMcpDelivery({ servers: lib, missing: [], delivery: { channel: true, transports: ['stdio', 'http'] }, own: new Set(['mine']) })).toEqual({
      servers: [lib[0], lib[1]],
      leftOut: [{ name: 'mine', reason: 'shadowed' }],
    });
  });
});
