import { basename } from 'node:path';
import { egress } from '@gugu/core/shared/egress';
import { shell } from 'electron';
import type { McpServer } from '@gugu/session-core/mcp';
import {
  authorizeMcpServer,
  McpAuthorizationCancelledError,
  McpAuthorizationDeniedError,
  McpAuthorizationTimeoutError,
  McpReauthorizationRequiredError,
} from '@main/core/integrations/mcp-oauth-flow';
import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import { guguMcpStdioRelayEntryPath } from '@main/worker-manifest';
import type { SessionLibraryMcpFact } from '@shared/core/sessions/session-config';
import {
  libraryMcpConflict,
  libraryMcpServerSchema,
  libraryMcpServersSchema,
  type LibraryMcpCheck,
  type LibraryMcpHarnessServer,
  type LibraryMcpInstall,
  type LibraryMcpInstallProgress,
  type LibraryMcpProjectServer,
  type LibraryMcpServer,
  type LibraryMcpSignIn,
} from '@shared/mcp-library';
import { guguToolsOffFromStored, guguToolsOffSchema, type GuguToolsOff } from '@shared/gugu-tool-groups';
import { GUGU_MCP_SERVER_NAME } from '../../../../foundation/gugu-mcp-name.mjs';
import { mcpService } from '../mcp/services/McpService';
import { checkLibraryMcp } from './check';
import { dockerState, hasOwnRuntime, installRuntime, runtimeOf } from './runtime';
import { forgetSignIn, saveSignIn, signInHeader } from './sign-in';
import { SecureStorageUnavailableError } from '../../../../foundation/secrets/secure-storage-unavailable';
import { SecretsAwayError } from '../../../../foundation/secrets/window-keys';

/** A connector's first start fetches and unpacks its own packages before it answers: hundreds of megabytes for some,
 * each file read by an antivirus as it lands. One that stops with a message still fails at once. */
const FIRST_START_MS = 15 * 60_000;

const libraryKV = new KV<{ servers: LibraryMcpServer[]; guguToolsOff: GuguToolsOff }>('mcp-library');

/**
 * 咕咕写进某家配置根的条目(独立 home 的家:`gugu` 那台,以及经 stdio 中继接进去的每一台)—— 不是用户配的,
 * 不列在「各家自己的」那一组里。认中继按**文件名**,❌ 按全路径:应用升级后路径会变,而旧条目要到下一次开会话才改写。
 */
/** 各家读回来的一台 → 资源库那一行的形状(去掉空的格子)。 */
function libraryShapeOf(server: McpServer): LibraryMcpHarnessServer['server'] {
  return {
    name: server.name,
    transport: server.transport,
    ...(server.command ? { command: server.command } : {}),
    ...(server.args?.length ? { args: server.args } : {}),
    ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
    ...(server.cwd ? { cwd: server.cwd } : {}),
    ...(server.url ? { url: server.url } : {}),
    ...(server.headers && Object.keys(server.headers).length > 0 ? { headers: server.headers } : {}),
  };
}

function isGuguOwnedServer(server: McpServer): boolean {
  if (server.name === GUGU_MCP_SERVER_NAME) return true;
  const relay = basename(guguMcpStdioRelayEntryPath());
  return (server.args ?? []).some((arg) => basename(arg) === relay);
}

/** 这台机器的 MCP 列表。存在 KV('mcp-library'),和提示词库同一种做法;别的机器经设备 RPC 问它自己的这一份。 */
export class McpLibraryService {
  /** 存着的读不懂 ⇒ 抛(❌ 当成空表:那会让下一次保存把用户的列表整个盖掉)。 */
  async list(): Promise<LibraryMcpServer[]> {
    return libraryMcpServersSchema.parse((await libraryKV.get('servers')) ?? []);
  }

  /** 写之前整份过一遍撞名(保留名、名字只差标点、同一个 URL):撞了的那一台送进会话时会被留在外面,❌ 先存进来。 */
  private async write(servers: LibraryMcpServer[]): Promise<void> {
    const parsed = libraryMcpServersSchema.parse(servers);
    for (const [index, server] of parsed.entries()) {
      const conflict = libraryMcpConflict(server, parsed.slice(0, index));
      if (conflict) throw new Error(`MCP '${server.name}' ${conflict.code}${'with' in conflict ? ` with '${conflict.with}'` : ''}`);
    }
    await libraryKV.setOrThrow('servers', parsed);
  }

  /** 加几台(粘进来的 JSON 可以一次几台);同名的一台都不加,整批报出来。 */
  async add(servers: LibraryMcpServer[]): Promise<void> {
    const current = await this.list();
    const taken = new Set(current.map((server) => server.name));
    const clash = servers.filter((server) => taken.has(server.name)).map((server) => server.name);
    if (clash.length > 0) throw new Error(`MCP already in the library: ${clash.join(', ')}`);
    await this.write([...current, ...servers.map((server) => libraryMcpServerSchema.parse(server))]);
  }

  /**
   * Install a connector from the directory: put in place what its command needs, start it once, and only then list it.
   * Whatever fails leaves the list as it was, so pressing again is the retry.
   */
  async install(server: LibraryMcpServer): Promise<LibraryMcpInstall> {
    const entry = libraryMcpServerSchema.parse(server);
    // One install per name. The same entry asked for again (the picker of another computer) hears how the first one ends;
    // a different one, say with another key, is not what is being installed. Taken before anything awaits.
    const asked = JSON.stringify(entry);
    const running = this.installs.get(entry.name);
    if (running) {
      if (running.asked !== asked) throw new Error(`MCP is already being installed: ${entry.name}`);
      return running.result;
    }
    const result = this.installUnlisted(entry).finally(() => {
      this.installs.delete(entry.name);
      this.installing.delete(entry.name);
    });
    this.installs.set(entry.name, { asked, result });
    return result;
  }

  private readonly installs = new Map<string, { asked: string; result: Promise<LibraryMcpInstall> }>();

  private async installUnlisted(entry: LibraryMcpServer): Promise<LibraryMcpInstall> {
    // Said before anything is downloaded.
    const current = await this.list();
    if (current.some((item) => item.name === entry.name) || libraryMcpConflict(entry, current)) {
      throw new Error(`MCP already in the library: ${entry.name}`);
    }
    return this.installNew(entry);
  }

  private readonly installing = new Map<string, LibraryMcpInstallProgress>();

  /** `null` when nothing is being installed under that name. */
  installProgress(name: string): LibraryMcpInstallProgress | null {
    return this.installing.get(name) ?? null;
  }

  private async installNew(entry: LibraryMcpServer): Promise<LibraryMcpInstall> {
    const step = (progress: LibraryMcpInstallProgress) => this.installing.set(entry.name, progress);
    let ready = entry;
    if (entry.transport === 'stdio') {
      if (entry.command === 'docker') {
        const docker = await dockerState();
        if (docker !== 'running') return { status: 'needs-docker', installed: docker === 'stopped' };
      }
      const runtime = runtimeOf(entry.command);
      if (runtime && !(await hasOwnRuntime(runtime))) {
        step({ step: 'runtime' });
        try {
          ready = { ...entry, command: await installRuntime(runtime, step) };
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          log.warn('connector runtime install failed', { server: entry.name, runtime, error: why });
          return { status: 'runtime-failed', runtime, error: why };
        }
      }
    }
    step({ step: 'connect' });
    const check = await checkLibraryMcp(ready, undefined, FIRST_START_MS);
    if (check.status === 'needs-login') return { status: 'rejected' };
    if (check.status === 'failed') return { status: 'failed', failure: check.failure };
    await this.add([{ ...ready, check }]);
    return { status: 'ok' };
  }

  /** 改一台;名字不能改(任务按名字记选了哪几台)。配置改了,上次的检测结果就不算数了。 */
  async update(server: LibraryMcpServer): Promise<void> {
    const current = await this.list();
    const index = current.findIndex((item) => item.name === server.name);
    if (index === -1) throw new Error(`MCP not in the library: ${server.name}`);
    const { check: _stale, auth: _asked, ...rest } = libraryMcpServerSchema.parse(server);
    // A web sign-in belongs to its address: edited elsewhere, the entry is an ordinary one again.
    const signedIn = current[index]!.auth;
    const kept = signedIn && rest.url === current[index]!.url ? { ...rest, auth: signedIn } : rest;
    await this.write(current.map((item, at) => (at === index ? kept : item)));
    if (signedIn && kept === rest) await forgetSignIn(server.name);
  }

  async remove(name: string): Promise<void> {
    const current = await this.list();
    if (!current.some((item) => item.name === name)) throw new Error(`MCP not in the library: ${name}`);
    this.cancelSignIn(name);
    await this.write(current.filter((item) => item.name !== name));
    if (current.some((item) => item.name === name && item.auth)) await forgetSignIn(name);
  }

  async setEnabledByDefault(name: string, enabledByDefault: boolean): Promise<void> {
    const current = await this.list();
    if (!current.some((item) => item.name === name)) throw new Error(`MCP not in the library: ${name}`);
    await this.write(current.map((item) => (item.name === name ? { ...item, enabledByDefault } : item)));
  }

  /** 内置那台关掉的工具组;认不出的 id 丢掉(见 `guguToolsOffFromStored`)。 */
  async guguToolsOff(): Promise<GuguToolsOff> {
    return guguToolsOffFromStored(await libraryKV.get('guguToolsOff'));
  }

  async setGuguToolsOff(off: GuguToolsOff): Promise<void> {
    await libraryKV.setOrThrow('guguToolsOff', guguToolsOffSchema.parse(off));
  }

  /** 手动检测一台,结果记回那条记录。 */
  async check(name: string): Promise<LibraryMcpCheck> {
    const server = (await this.list()).find((item) => item.name === name);
    if (!server) throw new Error(`MCP not in the library: ${name}`);
    const result = server.auth ? await this.checkSignedIn(server) : await checkLibraryMcp(server);
    // 检测跑着的时候那一台可能被改过或删了:只在它还是这一份时记回去。
    const latest = await this.list();
    const same = latest.find((item) => item.name === name);
    if (same && JSON.stringify({ ...same, check: undefined }) === JSON.stringify({ ...server, check: undefined })) {
      await this.write(latest.map((item) => (item.name === name ? { ...item, check: result } : item)));
    }
    return result;
  }

  private readonly signingIn = new Map<string, AbortController>();

  /**
   * Sign in on the web and connect. Called only from the button the person pressed: this is the one place that opens
   * an authorization page. Nothing is added unless they allow it; signing in again replaces the stored sign-in.
   */
  async signIn(server: LibraryMcpServer): Promise<LibraryMcpSignIn> {
    const { check: _stale, headers: _typed, ...entry } = libraryMcpServerSchema.parse({ ...server, auth: 'oauth' });
    if (entry.transport !== 'http' || !entry.url) throw new Error(`MCP '${entry.name}' has no address to sign in to`);
    // Known refusals are said before the person is sent to the browser.
    const before = await this.list();
    const clash = libraryMcpConflict(entry, before.filter((item) => item.name !== entry.name));
    if (clash || before.some((item) => item.name === entry.name && item.url !== entry.url)) {
      throw new Error(`MCP already in the library: ${entry.name}`);
    }
    this.cancelSignIn(entry.name);
    const controller = new AbortController();
    this.signingIn.set(entry.name, controller);
    try {
      const credentials = await authorizeMcpServer({
        serverUrl: entry.url,
        signal: controller.signal,
        openExternal: (url) => shell.openExternal(url),
      });
      if (controller.signal.aborted) return { status: 'cancelled' };
      await saveSignIn(entry.name, credentials);
      const current = await this.list();
      const added = current.find((item) => item.name === entry.name);
      await this.write(added
        ? current.map((item) => (item === added ? { ...entry, enabledByDefault: added.enabledByDefault } : item))
        : [...current, entry]);
      await this.check(entry.name);
      return { status: 'ok' };
    } catch (error) {
      if (error instanceof McpAuthorizationCancelledError) return { status: 'cancelled' };
      if (error instanceof McpAuthorizationDeniedError) return { status: 'denied' };
      if (error instanceof McpAuthorizationTimeoutError) return { status: 'timeout' };
      log.warn('library MCP sign-in failed', { server: entry.name, error: String(error) });
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (this.signingIn.get(entry.name) === controller) this.signingIn.delete(entry.name);
    }
  }

  cancelSignIn(name: string): void {
    this.signingIn.get(name)?.abort();
    this.signingIn.delete(name);
  }

  /** The list says «sign-in expired» from here on; nothing else happens until the person signs in again. */
  private async noteSignInExpired(name: string): Promise<void> {
    const current = await this.list();
    await this.write(current.map((item) => (item.name === name
      ? { ...item, check: { status: 'needs-login', at: new Date().toISOString(), tools: [] } }
      : item)));
  }

  private async expiring<T>(name: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof McpReauthorizationRequiredError) await this.noteSignInExpired(name);
      throw error;
    }
  }

  /**
   * `fetch` for a signed-in entry: each request carries the token current as it leaves. Turned away, the sign-in is
   * renewed and the request sent once more; if that cannot be, the other side's refusal is the answer.
   */
  private signedInFetch(name: string, url: string): typeof globalThis.fetch {
    return async (input, init) => {
      const send = (authorization: string) => {
        const headers = new Headers(init?.headers);
        headers.set('Authorization', authorization);
        return egress.fetch(input, { ...init, headers });
      };
      const used = await this.expiring(name, () => signInHeader(name, url));
      const response = await send(used);
      if (response.status !== 401) return response;
      let renewed: string;
      try {
        renewed = await this.expiring(name, () => signInHeader(name, url, used));
      } catch (error) {
        if (error instanceof McpReauthorizationRequiredError) return response;
        throw error;
      }
      const again = await send(renewed);
      if (again.status === 401) await this.noteSignInExpired(name);
      return again;
    };
  }

  private async checkSignedIn(server: LibraryMcpServer): Promise<LibraryMcpCheck> {
    const url = server.url ?? '';
    const at = new Date().toISOString();
    try {
      const Authorization = await signInHeader(server.name, url);
      return await checkLibraryMcp({ ...server, headers: { Authorization } }, this.signedInFetch(server.name, url));
    } catch (error) {
      if (error instanceof McpReauthorizationRequiredError) return { status: 'needs-login', at, tools: [] };
      log.info('library MCP check failed', { server: server.name, error: String(error) });
      const said = error instanceof SecretsAwayError || error instanceof SecureStorageUnavailableError ? { said: error.message } : {};
      return { status: 'failed', at, tools: [], failure: { kind: 'unreachable', ...said } };
    }
  }

  /**
   * Where a call to a signed-in entry goes, asked for on every call so a session started days ago still carries a
   * current token. An entry that was removed, or whose sign-in ran out, fails the call with that said.
   */
  async signedInEndpoint(name: string): Promise<{ url: string; headers: Record<string, string>; fetch: typeof globalThis.fetch }> {
    const server = (await this.list()).find((item) => item.name === name && item.auth);
    if (!server?.url) throw new Error(`${name} is not connected in Gugu any more; connect it again.`);
    // Said plainly to the agent: only the person can sign in again, from the connector's page.
    if (server.check?.status === 'needs-login') throw new McpReauthorizationRequiredError();
    const Authorization = await this.expiring(name, () => signInHeader(name, server.url!));
    return { url: server.url, headers: { Authorization }, fetch: this.signedInFetch(name, server.url) };
  }

  /**
   * 各家**自己的**用户级配置里的那几台(各家 adapter 的读法,只读文件、不跑 CLI),咕咕自己写进去的不算。
   * 资源库里与咕咕的那几台并排列出;❌ 改各家的文件。
   */
  async harnessServers(providerIds: readonly string[]): Promise<LibraryMcpHarnessServer[]> {
    const rows: LibraryMcpHarnessServer[] = [];
    for (const providerId of providerIds) {
      for (const server of await mcpService.listForAgent(providerId)) {
        if (isGuguOwnedServer(server)) continue;
        rows.push({ providerId, server: libraryShapeOf(server) });
      }
    }
    return rows;
  }

  /** #1800 一个项目里各家**项目级**的那几台(只读,见 `LibraryMcpProjectServer`);同名同配置的合成一行。 */
  async projectServers(providerIds: readonly string[], projectDir: string): Promise<LibraryMcpProjectServer[]> {
    const rows: LibraryMcpProjectServer[] = [];
    for (const providerId of providerIds) {
      for (const server of await mcpService.listProjectServers(providerId, projectDir)) {
        if (isGuguOwnedServer(server)) continue;
        const shape = libraryShapeOf(server);
        const same = rows.find((row) => JSON.stringify(row.server) === JSON.stringify(shape));
        if (same) { if (!same.readers.includes(providerId)) same.readers.push(providerId); continue; }
        rows.push({ readers: [providerId], server: shape });
      }
    }
    return rows;
  }

  /** 检测那一家自己的一台:咕咕照那份配置起一次,不记下来(那不是咕咕的记录)。 */
  async checkHarnessServer(providerId: string, name: string): Promise<LibraryMcpCheck> {
    const server = (await this.harnessServers([providerId])).find((row) => row.server.name === name);
    if (!server) throw new Error(`MCP ${name} is not in ${providerId}'s own config`);
    return checkLibraryMcp({ ...server.server, enabledByDefault: false });
  }

  /** 一条任务选中的那几台,按名字现取;列表里已经没有的名字原样报回来(任务的 `/mcp` 面板写明)。 */
  async selected(names: readonly string[]): Promise<{ servers: LibraryMcpServer[]; missing: string[] }> {
    const byName = new Map((await this.list()).map((server) => [server.name, server]));
    return {
      servers: names.flatMap((name) => byName.get(name) ?? []),
      missing: names.filter((name) => !byName.has(name)),
    };
  }
}

/**
 * 一条任务带的那几台里,哪几台送、哪几台留在外面和为什么 —— 按顺序判:资源库里已经没有 / 这一家这条腿收不到 /
 * 这条腿不收这种传输 / 这一家这条任务自己就有同名的(以它自己的为准)。和咕咕自己送的那几台撞名,在建能力包时再判一次。
 */
export function planLibraryMcpDelivery(input: {
  servers: readonly LibraryMcpServer[];
  missing: readonly string[];
  delivery: { channel: false } | { channel: true; transports: readonly ('stdio' | 'http')[] };
  own: ReadonlySet<string>;
}): { servers: LibraryMcpServer[]; leftOut: SessionLibraryMcpFact['leftOut'] } {
  const leftOut: SessionLibraryMcpFact['leftOut'] = input.missing.map((name) => ({ name, reason: 'missing' }));
  const { delivery } = input;
  if (!delivery.channel) {
    return { servers: [], leftOut: [...leftOut, ...input.servers.map((server) => ({ name: server.name, reason: 'no-channel' as const }))] };
  }
  const servers: LibraryMcpServer[] = [];
  for (const server of input.servers) {
    if (!delivery.transports.includes(server.transport)) leftOut.push({ name: server.name, reason: 'no-stdio' });
    else if (input.own.has(server.name)) leftOut.push({ name: server.name, reason: 'shadowed' });
    else servers.push(server);
  }
  return { servers, leftOut };
}

export const mcpLibraryService = new McpLibraryService();
