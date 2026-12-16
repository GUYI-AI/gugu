export type RemoteBrowserBinding = { deviceId: string; sessionId: string };

const bindings = new Map<string, RemoteBrowserBinding>();

export function bindRemoteBrowser(browserId: string, binding: RemoteBrowserBinding): void {
  bindings.set(browserId, binding);
}

export function unbindRemoteBrowser(browserId: string): void {
  bindings.delete(browserId);
}

function remoteBrowserBinding(browserId: string): RemoteBrowserBinding | null {
  return bindings.get(browserId) ?? null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);

/** 这条请求指向的回环端口(不是回环地址 ⇒ null)。 */
export function loopbackPortOf(url: string): number | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!LOOPBACK.has(parsed.hostname)) return null;
  if (parsed.port) return Number(parsed.port);
  if (parsed.protocol === 'http:' || parsed.protocol === 'ws:') return 80;
  if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') return 443;
  return null;
}

type LoopbackDecision = { pass: true } | { redirect: string } | { cancel: true };

export type LoopbackDeps = {
  binding: (browserId: string) => RemoteBrowserBinding | null;
  /** 这台电脑上的这个端口是不是这台机器某条转发的本机那一头;是 ⇒ 远端端口。 */
  remoteForLocal: (deviceId: string, localPort: number) => number | null;
  /** 转过来(已经转好就直接给):本机端口;转不成抛错。 */
  open: (input: { deviceId: string; sessionId: string; remotePort: number; holder: string }) => Promise<number>;
  status: (deviceId: string, remotePort: number) => { phase: string; localPort: number | null } | null;
};

export async function decideLoopbackRequest(
  details: { url: string; browserId?: string },
  deps: LoopbackDeps
): Promise<LoopbackDecision> {
  const port = loopbackPortOf(details.url);
  if (port === null || details.browserId === undefined) return { pass: true };
  const browserId = details.browserId;
  const binding = browserId ? deps.binding(browserId) : null;
  if (!browserId || !binding) return { pass: true };
  // 只有 `127.0.0.1:<转发的本机端口>` 才是那台机器:ssh 只绑在 127.0.0.1 上。`localhost` / `[::1]` / `0.0.0.0`
  // 可能被解析到 ::1、落到这台电脑上只听 IPv6 的别的服务(2026-09-24 实撞),所以一律改写成 127.0.0.1。
  const exact = new URL(details.url).hostname === '127.0.0.1';
  // 本机那一头、而且活着:页面自己的来源(页签加载的就是这个地址)。
  const mapped = deps.remoteForLocal(binding.deviceId, port);
  if (mapped !== null) {
    const link = deps.status(binding.deviceId, mapped);
    if (link?.phase === 'ready' && link.localPort === port) return exact ? { pass: true } : { redirect: rewrite(details.url, port) };
  }
  const remotePort = mapped ?? port;
  let localPort: number;
  try {
    localPort = await deps.open({ ...binding, remotePort, holder: browserId });
  } catch {
    // ❌ 放行:放行就是打到这台电脑自己的同号端口上。
    return { cancel: true };
  }
  if (exact && localPort === port) return { pass: true };
  return { redirect: rewrite(details.url, localPort) };
}

/** 改写到转发在这台电脑上的确切地址(127.0.0.1)。WebSocket 等协议原样保留。 */
function rewrite(url: string, localPort: number): string {
  const rewritten = new URL(url);
  rewritten.hostname = '127.0.0.1';
  rewritten.port = String(localPort);
  return rewritten.toString();
}

type Forwarding = Pick<LoopbackDeps, 'remoteForLocal' | 'open' | 'status'>;
let forwarding: Forwarding | null = null;

/** 端口转发那边(port-forward-controller.ts)起来时接上;没接上 = 一概放行(网页形态的会话页没有 SSH)。 */
export function setRemoteLoopbackForwarding(next: Forwarding | null): void {
  forwarding = next;
}

export async function browserLoopbackRequest(browserId: string, url: string): Promise<LoopbackDecision> {
  if (!bindings.has(browserId) || loopbackPortOf(url) === null) return { pass: true };
  if (!forwarding) return { cancel: true };
  return decideLoopbackRequest({ url, browserId }, { ...forwarding, binding: remoteBrowserBinding });
}
