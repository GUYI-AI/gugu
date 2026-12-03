import type { HarnessCatalogState } from './harness-model-catalog-types';

/**
 * 探到的清单能用多久。
 *
 * ⚠️ 这里是本功能最容易自伤的地方：**咕咕要修的那个缺陷，本质就是「缓存过期没人刷」** ——
 * codex 自己的 `~/.codex/models_cache.json` 停在 client 0.144.6，而 CLI 已经 0.146.0，于是它
 * 报出一个 codex 自己都不认识的 `gpt-5.6`。照抄那个形状等于把同一个坑挖进咕咕。
 *
 * 所以作废有两把闸，**版本是主闸、时间是兜底**：
 * - harness 版本一变就作废。模型清单跟着 CLI 版本走，这是最实在的触发器（上面那个案例就是它）。
 * - 版本没变也有 TTL：清单可以在服务端变而 CLI 不动（claude 的 `default` 指向、codex 的
 *   服务端清单都是这样），所以时间上也得有个尽头。
 */
const READY_TTL_MS = 60 * 60_000;

/**
 * 失败态只缓存很短一会儿。
 *
 * `not-installed` / `auth-required` 恰恰是用户**正在动手解决**的状态：他去装了、去登录了，
 * 回来一看还说「尚未安装」，那这个缓存就是在骗人。这里只够把连点几下的重复探测合并掉，
 * ❌ 不是真正意义上的缓存。
 */
export const FAILURE_TTL_MS = 30_000;

export interface CachedCatalog {
  state: HarnessCatalogState;
  /**
   * 探这一份时**全部输入**的指纹：起哪个进程、带哪些参数、带哪份 env（其中就有
   * `CLAUDE_CODE_EXECUTABLE` / `CODEX_PATH` 这类「到底跑哪一份拷贝」）、那条路径此刻指着的那份文件
   * （就地升级只换文件不换路径，#7081）、以及 harness 版本。
   *
   * ⚠️ 这一格从前是 `harnessVersion`，即拿版本号**代理**被探对象的身份 —— 而版本号是这份身份的
   * 有损投影：双账号（`claude2` 这类 `CLAUDE_CONFIG_DIR` wrapper）与裸 `claude` 指向同一个二进制、
   * 版本号逐字相同，换的只是登录身份，于是缓存键撞了。键一丢信息，正确性就只能靠**外部记得来通知**
   * （谁改了配置谁去 clear），而那张「谁通知谁」的表是「写者 × 缓存」那么大、靠注释维护的，
   * 那张表上已经有三份缓存、其中两份是漏掉之后补上去的，模型目录是第四份（#5605）。
   * 指纹让失效变成**派生**：输入变了自然查不中，没有人需要记得。
   *
   * `null` = 当时算不出（解析不出可执行文件 / 这家不说 ACP），那就只能靠 TTL——与旧版
   * 「两边都不知道版本」同一语义。字段**缺失**（盘上的旧结构行）则一律判不新鲜，重探一次。
   */
  inputsHash: string | null;
  probedAt: number;
}

/**
 * 落盘的只有 `ready`。
 *
 * `FAILURE_TTL_MS` 的抬头自己写着它「只够把连点几下的重复探测合并掉，**不是真正意义上的缓存**」——
 * 既然如此它就该只活在内存里（而并发去重本来就由 `inFlight` 负责）。把一条 `auth-required`
 * 写进 appSettings，等于让「用户当时还没登录」这个瞬时事实跨重启存活：#5605 里那句
 * `auth-required` 在盘上躺了 17 分钟，正是把去重写成缓存的直接后果。
 *
 * ⇒ 内存镜像保留全部（本次运行内照常去重），盘上只留成功的读数。
 */
export function persistableEntries(all: Record<string, CachedCatalog>): Record<string, CachedCatalog> {
  return Object.fromEntries(Object.entries(all).filter(([, e]) => e.state.kind === 'ready'));
}

/**
 * 缓存的落盘位置，由组合根注入（生产接 appSettings 表）。
 *
 * ❌ 模块不直接 import db：那会把 Electron `app` / drizzle 一起拽进来，单测又得崩在
 * `app.getPath`。不注入时退化成纯内存缓存 —— 仍然省掉同一次运行里的重复探测。
 */
export interface CatalogStore {
  read(): Promise<Record<string, CachedCatalog>>;
  write(all: Record<string, CachedCatalog>): Promise<void>;
}

export function isFresh(entry: CachedCatalog, inputsHash: string | null): boolean {
  const age = Date.now() - entry.probedAt;
  // 盘上的旧结构行（只记过版本号、没有指纹）：判不新鲜，重探一次把身份补齐。
  // ❌ 不按「两边都不知道」处理 —— 那会让升级前那份读数继续活到 TTL。
  if (entry.inputsHash === undefined) return false;
  // 主闸：输入变了就作废。两边都算得出时才比 —— 算不出就别假装比过了。
  // 缓存带指纹而此刻算不出（冷启尚未解析出可执行文件）时也必须作废：沿用旧目录会跳过后台探测，
  // 而 `staleTime: Infinity` 会把它冻结到 TTL。两边都为 null 才只能靠 TTL。
  // 这个冷启窗是有意的 per-harness 自愈：不等待全量依赖探测，直接触发该家的 ACP 探测，
  // 由 `refreshing` 轮询收敛到新目录或可见失败态。
  if (entry.inputsHash !== null && inputsHash === null) return false;
  if (entry.inputsHash !== null && inputsHash !== null
    && entry.inputsHash !== inputsHash) return false;
  return age < (entry.state.kind === 'ready' ? READY_TTL_MS : FAILURE_TTL_MS);
}
