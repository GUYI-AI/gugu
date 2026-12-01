import { win32 } from 'node:path';

/**
 * 后台探针**永远不许弹浏览器** —— 对所有 harness 一视同仁。
 *
 * 真出过事:owner 什么都没点,屏幕上冒出一页 Google 登录(#6335 的探针那一轮)。成因是这类 harness 在
 * `session/new` 里发现「配了 OAuth 但没凭据」时会**自己**拉起浏览器登录(antigravity 的
 * `agy_acp_server` stderr 原文「Credentials missing or invalid. Launching browser login flow...」)。
 * 探针是咕咕在后台读模型目录,用户没有发起任何登录 —— 那一页是凭空冒出来的。
 *
 * 做法:把 `BROWSER` 指向一个什么都不做的程序。Python 的 `webbrowser` 优先认 `$BROWSER`
 * (实测 agy_acp_server 1.1.1:`BROWSER=<记账脚本>` 时登录链接被记进脚本、没有任何窗口弹出),
 * Node 系 `open` 包在 Linux 上走 xdg-open 也认它。posix 上用 `true`(PATH 上恒在、退出码 0)。
 *
 * ⚠️ 只管这一条后台路。用户亲手点的登录(`startLogin` 的协议登录)**不带**它 —— 那一次浏览器就该弹。
 * Windows:指 `%SystemRoot%\System32\attrib.exe`。Python `webbrowser` 把 `$BROWSER` 整串当**一个**可执行
 *    文件、URL 作唯一参数(`Popen([name, url])`),**返回非 0 就接着试下一个 —— 最后落到 `windows-default`
 *    照样弹浏览器**,所以这里必须是「带任意一个参数都退出 0、没有副作用、不经 shell 解析」的真 `.exe`。
 *    2026-09-24 win-dev(Windows Server 2025,Python 3.12)实测:`attrib.exe <url>` 只读查询、退出 0,
 *    `webbrowser.open` 返回 True,`windows-default` 没被轮到。
 *    ❌ 别换成 `.cmd` / `.bat`:同一次实测里 URL 的 `&` 被 cmd 当成命令分隔符,后半截被当命令执行了。
 * ⚠️ 这只挡得住「经 $BROWSER 开浏览器」的实现;直接调 macOS `open` / LaunchServices 的 harness 挡不住。
 * 咕咕 server 上探针本来就不是会话、不带会话的 `BROWSER`(server-browser-env.ts),开的网页到不了任何人的桌面。
 *    ❌ 不因此去改 PATH 屏蔽 `open`:那会连 harness 正常要用的子命令一起打断。
 */
export function suppressBrowserLaunch(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  if (platform === 'win32') {
    const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? process.env.SystemRoot ?? 'C:\\Windows';
    return { ...env, BROWSER: win32.join(systemRoot, 'System32', 'attrib.exe') };
  }
  return { ...env, BROWSER: 'true' };
}
