/**
 * 会话和终端跑不跑在 tmux 里 —— spawn 与退出拆除共用这一个答案:跑进 tmux 的,退出时 detach。
 *
 * #6264 POSIX 咕咕 server(桌面的账号进程也是)上一律跑在 tmux 里(product spec 第 5 条「切换不影响终端会话」):
 * 升级、重启、崩溃只换掉 server 进程,终端里的程序与回滚历史留在 tmux 服务端,账号进程回来后照名字接回去。
 * 只在包里真带了 tmux(入口设了 GUGU_TMUX_BIN)时才这么做;开发时手动起的 server 没有它。Windows 不走 tmux。
 */
export function resolveTmuxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return process.platform !== 'win32' && env.GUGU_SERVER_MODE === '1' && Boolean(env.GUGU_TMUX_BIN?.trim());
}
