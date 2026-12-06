import { parseGroupFileLink, parseGuguLink } from '@gugu/core/shared/ui/guguLink';
/**
 * agent 用 `session_open_in_tab` 给人打开过的文件与网页 —— 这一轮的「产出」(#7193)。
 *
 * 认的这一步放在这里(调用的数据模型旁边),三处读同一份:桌面会话页与手机会话页画附件卡
 * (session-chat-ui `state/opened-outputs.ts`),机器回答手机「把那个文件给我看看」时核对这条会话
 * 真的打开过它(session-timeline service `readOpenedFile`)。
 */
import { catalogCall } from './tool-calls';
import type { TranscriptItem } from './turn';

/** 打开过的一份东西。宿主给每条会话记的「输出」(desktop `sessions/session-outputs.ts`)就是这个形状:点卡片与从「输出」重开是同一份。 */
export type OpenedOutput = { kind: 'file'; path: string } | { kind: 'page'; url: string };

/**
 * 咕咕给 agent 的那台 MCP server 的名字。gugu 拉起的会话叫 `gugu`(electron/mcp/gugu-mcp-name.mjs);
 * 用户自己装的 Claude Code 插件形态叫 `plugin_<插件名>_gugu`。只认这两种,❌ 按 `open_in_tab` 子串猜 ——
 * 别的 server 恰好有个同名工具,猜错就凭空多一张卡。
 */
export function isGuguServer(server: string | undefined): boolean {
  return server === 'gugu' || (server?.startsWith('plugin_') === true && server.endsWith('_gugu'));
}

/**
 * How harnesses that do not use the `mcp__<server>__<tool>` convention name the gugu server's tools: opencode, kilocode
 * and mimocode write `gugu_<tool>`, copilot `gugu-<tool>`. Each harness declares its spelling in
 * `capabilities.mcp.toolNames`; a session-plugins test checks every declared prefix against `parseMcpToolName`.
 */
const GUGU_BARE_TOOL_PREFIXES = ['gugu_', 'gugu-'] as const;

/**
 * An MCP call's server and tool, from the name the harness gave it: `mcp__<server>__<tool>`, or the gugu server's bare
 * spellings above. Any other name stays unrecognized: ❌ guessing a server would invent one that does not exist.
 * It goes by name because ACP's tool kinds have no MCP kind: without this every MCP call folds into an unknown tool
 * that shows only its raw name (owner, 2026-09-05).
 */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  if (name.startsWith('mcp__')) {
    const rest = name.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    if (sep <= 0) return null;
    const server = rest.slice(0, sep);
    const tool = rest.slice(sep + 2);
    return server && tool ? { server, tool } : null;
  }
  const prefix = GUGU_BARE_TOOL_PREFIXES.find((candidate) => name.startsWith(candidate) && name.length > candidate.length);
  return prefix ? { server: 'gugu', tool: name.slice(prefix.length) } : null;
}

const OPEN_IN_TAB_TOOL = 'session_open_in_tab';

function parseObject(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function stringField(bag: Record<string, unknown> | null, key: string): string | null {
  const value = bag?.[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * 这一条是一次成功的打开吗;是就给出打开的是什么。失败的打开不算 —— 它留在过程里照普通工具行画,
 * 失败要看得见原因,❌ 画成一张点不开的卡。
 *
 * 取值以**工具的回答**为准(绝对路径、归一过的网址:`session-orchestration.ts` 的 openFileInTab /
 * openBrowserInTab),回答读不出来才退到入参。只请一个 App 上屏(`app_tab` 而没有 path)不算 ——
 * 那不是一份东西,从「+」随时能再开。`gugu-file://` 是群文件夹里的文件,它在群里有自己的位置,也不算。
 * 入参里的路径只在它本身是绝对路径时才用:相对路径是相对会话目录的,这里不知道会话目录,
 * 照字面记下来,手机去取时就会按别的目录解析,取到别的文件或取不到。
 */
export function openedOutputOf(item: TranscriptItem): OpenedOutput | null {
  if (item.kind !== 'mcp-tool-call') return null;
  if (item.tool !== OPEN_IN_TAB_TOOL || !isGuguServer(item.server) || item.status !== 'done') return null;
  const input = parseObject(item.rawInput);
  const answer = parseObject(item.outputText) ?? parseObject(item.rawOutput);
  const url = stringField(answer, 'url') ?? stringField(input, 'url');
  if (url) return parseGuguLink(url) !== null ? null : { kind: 'page', url };
  const path = stringField(answer, 'path') ?? absolutePath(stringField(input, 'path'));
  return path ? { kind: 'file', path } : null;
}

/** POSIX `/x`、Windows `C:\x` / `C:/x` / `\\server\x`。其余 → null。 */
function absolutePath(path: string | null): string | null {
  return path && (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')) ? path : null;
}

/**
 * The local files a turn's own gugu calls put into a message, keyed as `openedOutputKey` keys them: a file the agent both
 * opened and sent in one turn is one output, already in the message, so it gets no card (shuxue, 2026-12-07, option B).
 * A file is sent by a successful `message_send` naming it by `file_path`, or naming by `file` the link a `file_put` of
 * that turn answered for a `file_path`. Only absolute paths count: a relative one is relative to a session directory this
 * layer does not know, and an unrecognised send leaves the card in place rather than hide one never sent.
 */
export function sentFileKeys(items: readonly TranscriptItem[]): Set<string> {
  const calls = items.flatMap((item) => {
    if (item.kind !== 'mcp-tool-call' || item.status !== 'done' || item.parentToolCallId || !isGuguServer(item.server)) return [];
    const viaCatalog = catalogCall(item.tool, item.rawInput);
    const args = viaCatalog ? viaCatalog.args as Record<string, unknown> | null : parseObject(item.rawInput);
    const tool = viaCatalog?.tool ?? item.tool;
    return [{ tool, args: args && typeof args === 'object' ? args : null, answer: parseObject(item.outputText) ?? parseObject(item.rawOutput) }];
  });
  const putPaths = new Map<string, string>();
  for (const call of calls) {
    const path = absolutePath(stringField(call.args, 'file_path'));
    const link = parseGroupFileLink(stringField(call.answer, 'file') ?? '');
    if (call.tool === 'file_put' && path && link) putPaths.set(link.itemId, path);
  }
  const sent = new Set<string>();
  for (const call of calls) {
    if (!/^message_send(?:_file)?$/.test(call.tool)) continue;
    const link = parseGroupFileLink(stringField(call.args, 'file') ?? '');
    const path = absolutePath(stringField(call.args, 'file_path')) ?? (link ? putPaths.get(link.itemId) : undefined);
    if (path) sent.add(openedOutputKey({ kind: 'file', path }));
  }
  return sent;
}

/** 本机文件的路径:`path` 打开的,或者用 `file://` 网址打开的那一页。其余网页 → null。 */
export function openedFilePath(output: OpenedOutput): string | null {
  if (output.kind === 'file') return output.path;
  let parsed: URL;
  try {
    parsed = new URL(output.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;
  try {
    const path = decodeURIComponent(parsed.pathname);
    // Windows 的 `file:///C:/x` → `C:/x`。
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

/** 同一份东西认作一张卡:同一个文件用 path 开和用 file:// 开是同一个。 */
export function openedOutputKey(output: OpenedOutput): string {
  const path = openedFilePath(output);
  return path ? `file:${path}` : `page:${output.kind === 'page' ? output.url : ''}`;
}
