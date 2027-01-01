/**
 * What the `gugu-server` command line says to a person, in Chinese or English.
 *
 * The language is the shell's, as for the other command line tools on the machine: Chinese when the locale is Chinese,
 * English otherwise (`C`, unset, any other language). Lines a program reads are not here: they are fixed marks, exit
 * codes and JSON (server-login-marks.ts, attach-protocol.ts, server-status.ts).
 */
import { machineLimitMessage, MACHINE_LIMIT_NEXT_STEP, type MachineLimitRefusal } from '@gugu/core/cloud/machineLimit'
import { REMOTE_TUNNEL_OPEN, SERVER_LOGIN_ACTION } from '@gugu/core/cloud/remoteTunnel'
import { serverCommand } from '@gugu/core/cloud/serverCommand'
import { matchSupportedLocale, type SupportedLocale } from '../../shared/locale'

const bin = serverCommand()

// `gugu-server revoke-login` in both usage texts stays written out: a desktop app removing a machine looks for exactly
// that in the output of `help` (ssh-uninstall.ts), and only desktop apps run it.
const zhUsage = `用法:
  ${bin}                    运行咕咕 server(常驻;一般由系统服务拉起)
  ${bin} login              ${REMOTE_TUNNEL_OPEN ? '在这台服务器上登录一个咕咕账号(链接 + 短码,不需要浏览器)' : '远程隧道暂未开放:在咕咕桌面用远程 SSH 添加这台机器'}
                                 一个系统用户只能登录一个咕咕账号;另一个账号请使用另一个系统用户
  ${bin} login --grant-stdin 用咕咕桌面经 SSH 递来的一次性凭证登录(桌面自动调用,不用手敲)
  ${bin} login --name 名字   设置这台机器在设备列表里的名称
  ${bin} logout [邮箱]      退出登录(登录了好几个人时写上是谁)
  ${bin} status [--json]    看看版本、登录了谁、在不在跑、数据放在哪;登录失效 / 被移除的账号也列出来
  ${bin} --version          只打出这份咕咕 server 的版本号
  ${bin} service install    注册常驻服务:SSH 断开不停、重启自己起来(不要 root)
  ${bin} start              启动已安装的 server 或重新登录后恢复运行
  ${bin} service uninstall  移除常驻服务
  ${bin} stop               停掉正在运行的 server(连同各账号的进程)
  ${bin} selftest           检查这份咕咕 server 在这台机器上能不能跑(原生模块、自带的 tmux)
  ${bin} prepare-install    安装器核对包与既有安装的环境(不读取账号凭据)
  ${bin} unregister
                                 把这台机器从这个账号里移除并注销登录(卸载时自动调用)
  gugu-server revoke-login <owner> --session-id | --confirmed-session <id>
                                卸载时报告账号会话，或在桌面确认撤销后清理本地凭据
  ${bin} link [--adopt-ssh]
                                 把标准输入输出接到这个账号的咕咕 server 上(远程 SSH:桌面经 SSH 自动调用)
  ${bin} agent-home status
  ${bin} agent-home import <provider> [--groups settings,mcp,...]
  ${bin} agent-home skip <provider>
  ${bin} open-url <网址或文件>
                                 在正看着这条会话的咕咕桌面上打开网页(会话进程的 $BROWSER 就是它)
  ${bin} resume
                                 通知保留的账号进程恢复连接并立即补收消息
  ${bin} match-version (--desktop <桌面 id> --version <版本> | --apply <版本>)
                                 旧桌面兼容入口:查看 current/已准备目标，或确认重启到已准备目标`

const enUsage = `Usage:
  ${bin}                    Run Gugu server (stays running; usually started by the system service)
  ${bin} login              ${REMOTE_TUNNEL_OPEN ? 'Sign in to a Gugu account on this server (a link and a code, no browser needed here)' : 'Remote tunnel is not available yet: add this machine over Remote SSH in the Gugu desktop app'}
                                 One system user signs in to one Gugu account; use another system user for another account
  ${bin} login --grant-stdin Sign in with a one-time grant from the Gugu desktop app over SSH (the app runs this)
  ${bin} login --name NAME  Set this machine's name in the device list
  ${bin} logout [email]     Sign out (name the account if several are signed in)
  ${bin} status [--json]    Show the version, the signed-in account, whether it is running and where its data is; also lists expired and removed sign-ins
  ${bin} --version          Print only this Gugu server's version
  ${bin} service install    Register the service: keeps running after SSH closes and starts after a reboot (no root)
  ${bin} start              Start the installed server, or resume it after signing in again
  ${bin} service uninstall  Remove the service
  ${bin} stop               Stop the running server (and its account processes)
  ${bin} selftest           Check whether this Gugu server can run on this machine (native modules, bundled tmux)
  ${bin} prepare-install    For the installer: check the package against the existing installation (reads no credentials)
  ${bin} unregister
                                 Remove this machine from the account and sign out (run by the uninstaller)
  gugu-server revoke-login <owner> --session-id | --confirmed-session <id>
                                 For uninstall: report the account's session, or clear local credentials once the desktop app has revoked it
  ${bin} link [--adopt-ssh]
                                 Connect standard input and output to this account's Gugu server (Remote SSH: the desktop app runs this)
  ${bin} agent-home status
  ${bin} agent-home import <provider> [--groups settings,mcp,...]
  ${bin} agent-home skip <provider>
  ${bin} open-url <URL or file>
                                 Open a page in the Gugu desktop app viewing this session (a session's $BROWSER is this command)
  ${bin} resume
                                 Tell the running account process to reconnect and fetch messages now
  ${bin} match-version (--desktop <desktop id> --version <version> | --apply <version>)
                                 For older desktop apps: show the current and prepared versions, or confirm a restart into the prepared one`

const zh = {
  usage: zhUsage,
  unknownCommand: (command: string) => `不认识的命令:${command}`,
  unknownArgument: (argument: string) => `不认识的参数:${argument}`,
  usageOf: (command: string) => `用法:${bin} ${command}`,
  usageOpenUrl: `用法:${bin} open-url <网址或文件>`,
  usageMatchVersion: `用法:${bin} match-version --desktop <桌面 id> --version <版本> [--protocol <n>]`,
  accountNeedsId: '--account 后面要写账号 id',
  applyNeedsVersion: '--apply 后面要写版本号',
  dataDirectoryUnusable: (directory: string, reason: string) => `数据目录 ${directory} 不能用:${reason}`,

  notSignedInHere: '这台机器上没有登录的账号。',
  signedInHere: (who: string) => `这台机器登录的是 ${who}。`,
  noGuguAccount: '这台机器上尚未登录咕咕账号。',
  noAccountConfigured: '这台机器上尚未配置账号。',
  otherAccount: (current: string, requested?: string) => requested
    ? `当前账号是 ${current}，与请求的账号 ${requested} 不符。` : `当前账号是 ${current}，与请求的账号不符。`,
  noSuchAccount: (userId: string | undefined) => `没有这个账号:${userId ?? '(未指定)'}`,

  signedInMeanwhile: '退出期间这台机器又登录过,新的登录留着,没有删除。',
  signedOut: (who: string) => `已退出 ${who}。server 已停止;账号数据保留。`,
  signOutUnfinished: (pid: number) => `server 进程 ${pid} 尚未退出，退出登录未完成。`,

  status: {
    version: (version: string) => `版本:${version}`,
    dataDirectory: (directory: string) => `数据目录:${directory}`,
    server: (running: { pid: number; version: string | null } | null) =>
      `运行状态:${running ? `在运行(进程 ${running.pid}${running.version ? `,版本 ${running.version}` : ''})` : '没在运行'}`,
    service: (state: string) => `常驻服务:${state}`,
    needsMigration: (accounts: string) => `需要先执行 ${bin} start 迁移账号目录：${accounts}`,
    noAccounts: `登录的账号:无(${SERVER_LOGIN_ACTION})`,
    accounts: '登录的账号:',
    running: (pid: number) => `在运行(进程 ${pid})`,
    notRunning: '没在运行',
    removed: (at: string) => `已从账号移除(${at}),重新登录:${SERVER_LOGIN_ACTION}`,
    loggedOut: `已退出登录,重新登录:${SERVER_LOGIN_ACTION}`,
    expired: (since: string) => `登录已失效(${since} 起),重新登录:${SERVER_LOGIN_ACTION}`,
  },

  stop: {
    systemdDidNotStop: (pid: number) => `systemd 未能停止 server 进程 ${pid}`,
    systemdUnreachable: '无法连接 systemd 用户会话，server 尚未停止。',
    systemdFailed: (output: string) => `systemd 停止 server 失败:${output}`,
    notRunning: 'server 没在运行。',
    stopped: '已停止。',
    next: `再次启动请执行 ${bin} start;移除开机自启请执行 ${bin} service uninstall。`,
  },

  service: {
    server: (version: string | null) => (version ? `咕咕 server ${version}` : '咕咕 server'),
    commandFailed: (command: string, output: string) => `${command} 失败:${output}`,
    systemdRegistered: (file: string) => `已注册为 systemd 用户服务(${file})。`,
    staysRunning: 'SSH 断开后继续运行、机器重启后自动启动。',
    needsLinger: '⚠ 断开 SSH 或重启后 server 会停。请管理员执行一次:',
    launchdRegistered: (file: string) => `已注册为 launchd 用户代理(${file})。`,
    alreadyRunning: (server: string, pid: number) => `${server} 已在运行(进程 ${pid})。`,
    waitsForIdle: '账号尚未确认空闲,保留正在运行的版本,等待下次换版。',
    replacing: (server: string, pid: number, version: string) => `正在把 ${server}(进程 ${pid})换成 ${version}。`,
    interrupts: '⚠ 有智能体正在运行,正在进行的回复会被中断。',
    accountsBehind: (version: string, log: string) => `⚠ 守护进程已运行 ${version},账号尚未运行目标包。日志:${log}`,
    oldStillRunning: (server: string, pid: number) =>
      `⚠ 旧的 ${server}(进程 ${pid})没有退出。请执行 ${bin} stop,再执行 ${bin} service install。`,
    oldHoldsLock: (server: string, pid: number) =>
      `⚠ 旧的 ${server}(进程 ${pid})没有退出或释放锁。请执行 ${bin} stop,再执行 ${bin} service install。`,
    otherVersionRunning: (server: string, pid: number, version: string) =>
      `⚠ 在运行的是 ${server}(进程 ${pid}),不是 ${version}。请执行 ${bin} stop,再执行 ${bin} service install。`,
    didNotStart: (log: string) => `⚠ server 没有启动。日志:${log}`,
    noSystemdSession: '没有 systemd 用户会话,改用后台进程常驻。',
    cronAdded: '已加入 crontab @reboot,重启后自动启动。',
    noCrontab: `⚠ 没有可用的 crontab,重启后需再执行:${bin} service install`,
    shellHasNoSession: '⚠ 当前 shell 无法连接 systemd 用户会话(su、docker exec 时常见)。请任选其一:',
    signInDirectly: (user: string) => `  · 以 ${user} 直接 SSH 登录后执行:${bin} service install`,
    askForLinger: (user: string) => `  · 请管理员执行 sudo loginctl enable-linger ${user},再重新安装`,
    systemdRestarts: '当前 shell 无法连接 systemd 用户会话,改由 systemd 以新版本重启。',
    removed: `已移除常驻服务。停止当前进程:${bin} stop`,
    launchdState: (file: string) => `launchd 用户代理(${file})`,
    systemdState: (active: string, linger: boolean) =>
      `systemd 用户服务,${active},${linger ? '断开 SSH 后继续运行' : '⚠ 未开启 linger,断开 SSH 后会停'}`,
    cronState: 'crontab @reboot 自启(无 systemd 用户会话)',
    keeperState: `keeper 正在守护,未登记开机自启(执行 ${bin} service install)`,
    unregistered: '未注册常驻服务',
    unregisteredNext: `未注册常驻服务(执行 ${bin} service install)`,
  },

  login: {
    nameMissing: '请在 --name 后填写设备名。以 -- 开头的参数用于命令选项。',
    noGrant: '标准输入里没有有效的登录凭证。',
    tunnelClosed: `远程隧道暂未开放。\n请${SERVER_LOGIN_ACTION}。`,
    notStarted: (status: number, answer: string) => `登录请求没发出去(${status}): ${answer}`,
    openLink: '请在已登录的咕咕桌面端或手机端里点开以下链接。不要转给他人。',
    code: (code: string, minutes: number) => `短码:${code}(${minutes} 分钟内有效)`,
    check: (host: string) => `核对机器名是 ${host} 且短码一致，再点「允许」。`,
    notYou: '不是你自己发起的,别点允许。',
    waiting: '等待确认…',
    machineLimit: (refusal: MachineLimitRefusal | null) => refusal?.message ?? `没有登上:${machineLimitMessage(refusal)}\n${MACHINE_LIMIT_NEXT_STEP}`,
    denied: '登录被拒绝。',
    expired: `短码已过期,请重新执行 ${bin} login。`,
    failed: (status: number, answer: string) => `登录出错(${status}): ${answer}`,
    alreadySignedIn: (who: string) => `这台机器已登录 ${who}。要重新登录或换账号，请先执行 ${bin} logout。`,
    noNetwork: (reason: string) => `连不上咕咕服务器:${reason}。检查网络后重新执行 ${bin} login。`,
    sessionFailed: (status: number, reason: string) => `换取登录会话失败(${status}): ${reason}`,
    noUserId: '登录令牌里没有用户 id(sub)',
    deviceNotRegistered: (reason: string) => `无法登记设备：${reason}。请重新执行 ${bin} login。`,
    nameNotSet: (name: string, reason: string) => `无法设置设备名 ${name}：${reason}。请重新执行 ${bin} login。`,
    signedInMeanwhile: '登录期间这台机器已经登上了,这次登录没有覆盖它。',
    done: (who: string) => `已登录 ${who}。`,
    next: '上线后会出现在咕咕的设备列表里。',
    serverRunning: '咕咕 server 正在运行，会自动接上这个账号。',
    serverRunningPid: (pid: number) => `咕咕 server 正在运行(进程 ${pid})，会自动接上这个账号。执行 ${bin} status 查看。`,
    keeperRunning: (pid: number) => `守护进程已在运行(进程 ${pid})。执行 ${bin} status 查看。`,
    startRequested: '已请求启动咕咕 server。',
    startRequestedCheck: `已请求启动咕咕 server。执行 ${bin} status 查看进程和版本。`,
    backgroundNotStarted: '后台进程没能启动',
    serverNotStarted: (reason: string) => `已登录，但没能启动咕咕 server：${reason}。请执行 ${bin} start。`,
  },

  account: {
    unreachable: (email: string | null) => `${email ?? '这个账号'}的咕咕 server 未运行或版本太旧。执行 ${bin} status 查看。`,
    connectFailed: (email: string | null, reason: string) => `无法连接${email ?? '这个账号'}的咕咕 server 进程:${reason}`,
    noAnswerInTime: '账号进程没有及时应答',
    protocolError: (reason: string) => `协议出错:${reason}`,
    refused: '账号进程拒绝了这次请求',
    hungUp: '账号进程没有应答就断开了',
    linkRefused: '账号进程拒绝了设备连接(没有说原因)',
    sshNotRecorded: (reason: string) => `无法记录「这台机器是远程 SSH」:${reason}`,
    notUpAfter: (seconds: number, detail: string) => `等了 ${seconds} 秒,账号进程还是没起来。${detail}`,
    badTimeZone: '账号时区资料无效，未发送恢复通知',
    badResumeAnswer: '账号进程返回了无法识别的恢复应答',
    resumeRefused: '账号进程没有接受恢复通知',
  },

  matchVersion: {
    rolledBack: (bad: string, back: string | null | undefined) => `${bad} 启动失败，已回滚到 ${back ?? 'previous version'}`,
    unfinished: (version: string, outcome: string) => `换版请求 ${version} 未完成: ${outcome}`,
    noOutcome: (seconds: number) => `等了 ${seconds} 秒，未收到这次安装级换版请求的结论。`,
    notRunning: `咕咕 server 没在运行:执行 ${bin} start`,
    notPrepared: (version: string) => `${version} 尚未准备好或未确认重启;请等待 server 准备完成后确认现在重启。`,
  },
}

const en: typeof zh = {
  usage: enUsage,
  unknownCommand: (command) => `Unknown command: ${command}`,
  unknownArgument: (argument) => `Unknown argument: ${argument}`,
  usageOf: (command) => `Usage: ${bin} ${command}`,
  usageOpenUrl: `Usage: ${bin} open-url <URL or file>`,
  usageMatchVersion: `Usage: ${bin} match-version --desktop <desktop id> --version <version> [--protocol <n>]`,
  accountNeedsId: '--account needs an account id',
  applyNeedsVersion: '--apply needs a version',
  dataDirectoryUnusable: (directory, reason) => `Cannot use the data directory ${directory}: ${reason}`,

  notSignedInHere: 'No account is signed in on this machine.',
  signedInHere: (who) => `This server is signed in as ${who}.`,
  noGuguAccount: 'No Gugu account is signed in on this machine.',
  noAccountConfigured: 'No account is set up on this machine.',
  otherAccount: (current, requested) => `The current account is ${current}, not the requested ${requested ?? 'one'}.`,
  noSuchAccount: (userId) => `No such account: ${userId ?? '(not given)'}`,

  signedInMeanwhile: 'This machine was signed in again during sign-out. The new sign-in was kept.',
  signedOut: (who) => `Signed out ${who}. The server has stopped; account data is kept.`,
  signOutUnfinished: (pid) => `Server process ${pid} has not exited, so sign-out is not complete.`,

  status: {
    version: (version) => `Version: ${version}`,
    dataDirectory: (directory) => `Data directory: ${directory}`,
    server: (running) => `Server: ${running ? `running (pid ${running.pid}${running.version ? `, version ${running.version}` : ''})` : 'not running'}`,
    service: (state) => `Service: ${state}`,
    needsMigration: (accounts) => `Run ${bin} start first to move the account directory: ${accounts}`,
    noAccounts: `Signed-in accounts: none (run ${bin} login)`,
    accounts: 'Signed-in accounts:',
    running: (pid) => `running (pid ${pid})`,
    notRunning: 'not running',
    removed: (at) => `removed from the account (${at}). To sign in again, run ${bin} login`,
    loggedOut: `signed out. To sign in again, run ${bin} login`,
    expired: (since) => `sign-in expired (since ${since}). To sign in again, run ${bin} login`,
  },

  stop: {
    systemdDidNotStop: (pid) => `systemd could not stop server process ${pid}`,
    systemdUnreachable: 'Cannot reach the systemd user session. The server is still running.',
    systemdFailed: (output) => `systemd could not stop the server: ${output}`,
    notRunning: 'The server is not running.',
    stopped: 'Stopped.',
    next: `To start it again, run ${bin} start. To stop it from starting at boot, run ${bin} service uninstall.`,
  },

  service: {
    server: (version) => (version ? `Gugu server ${version}` : 'Gugu server'),
    commandFailed: (command, output) => `${command} failed: ${output}`,
    systemdRegistered: (file) => `Registered as a systemd user service (${file}).`,
    staysRunning: 'It keeps running after SSH closes and starts after a reboot.',
    needsLinger: '⚠ The server will stop when SSH closes or the machine reboots. Ask an administrator to run once:',
    launchdRegistered: (file) => `Registered as a launchd user agent (${file}).`,
    alreadyRunning: (server, pid) => `${server} is running (pid ${pid}).`,
    waitsForIdle: 'The account may still be busy. The running version stays until the next update.',
    replacing: (server, pid, version) => `Replacing ${server} (pid ${pid}) with ${version}.`,
    interrupts: '⚠ Agents are running. Replies in progress will be interrupted.',
    accountsBehind: (version, log) => `⚠ The server is on ${version}, but the account is not running it yet. Log: ${log}`,
    oldStillRunning: (server, pid) => `⚠ The old ${server} (pid ${pid}) did not exit. Run ${bin} stop, then ${bin} service install.`,
    oldHoldsLock: (server, pid) => `⚠ The old ${server} (pid ${pid}) did not exit or release its lock. Run ${bin} stop, then ${bin} service install.`,
    otherVersionRunning: (server, pid, version) =>
      `⚠ ${server} (pid ${pid}) is running, not ${version}. Run ${bin} stop, then ${bin} service install.`,
    didNotStart: (log) => `⚠ The server did not start. Log: ${log}`,
    noSystemdSession: 'No systemd user session; running as a background process instead.',
    cronAdded: 'Added to crontab @reboot. It starts after a reboot.',
    noCrontab: `⚠ No crontab is available. After a reboot, run: ${bin} service install`,
    shellHasNoSession: '⚠ This shell cannot reach the systemd user session (common with su and docker exec). Do one of these:',
    signInDirectly: (user) => `  · Sign in over SSH as ${user}, then run: ${bin} service install`,
    askForLinger: (user) => `  · Ask an administrator to run sudo loginctl enable-linger ${user} and then install again`,
    systemdRestarts: 'This shell cannot reach the systemd user session. systemd will restart the server on the new version.',
    removed: `Service removed. To stop the current process, run ${bin} stop`,
    launchdState: (file) => `launchd user agent (${file})`,
    systemdState: (active, linger) => `systemd user service, ${active}, ${linger ? 'keeps running after SSH closes' : '⚠ linger is off, so it stops when SSH closes'}`,
    cronState: 'starts from crontab @reboot (no systemd user session)',
    keeperState: `kept running by the keeper, but not set to start at boot (run ${bin} service install)`,
    unregistered: 'not registered',
    unregisteredNext: `not registered (run ${bin} service install)`,
  },

  login: {
    nameMissing: 'Give a device name after --name. Names starting with -- are read as options.',
    noGrant: 'Standard input has no valid sign-in grant.',
    tunnelClosed: 'Remote tunnel is not available yet.\nAdd this machine over Remote SSH in the Gugu desktop app: Settings → Devices → Add a machine.',
    notStarted: (status, answer) => `Could not send the sign-in request (${status}): ${answer}`,
    openLink: 'Open this link in the Gugu app on a computer or phone where you are signed in. Do not share it.',
    code: (code, minutes) => `Code: ${code} (valid for ${minutes} minutes)`,
    check: (host) => `Check that the machine is ${host} and the code matches, then choose Allow.`,
    notYou: 'Do not allow a request you did not start.',
    waiting: 'Waiting for confirmation…',
    machineLimit: (refusal) => refusal?.message ?? `${
      refusal?.limit === 'tunnel'
        ? `Not signed in: you can connect up to ${refusal.max} Gugu servers through Gugu Cloud (remote tunnel), and ${refusal.used} are connected. Machines added over Remote SSH from the desktop app do not count.`
        : refusal?.limit === 'total'
          ? `Not signed in: your account can connect up to ${refusal.max} Gugu servers, and ${refusal.used} are connected.`
          : 'Not signed in: your account has reached its Gugu server limit.'
    }\nIn the Gugu desktop app, remove a machine you no longer use in Settings → Devices, or upgrade in Settings → Subscriptions, then run ${bin} login again.`,
    denied: 'The sign-in was denied.',
    expired: `The code has expired. Run ${bin} login again.`,
    failed: (status, answer) => `Sign-in failed (${status}): ${answer}`,
    alreadySignedIn: (who) => `This server is already signed in as ${who}. To sign in again or change accounts, run ${bin} logout first.`,
    noNetwork: (reason) => `Could not reach Gugu: ${reason}. Check the network, then run ${bin} login again.`,
    sessionFailed: (status, reason) => `Could not get a session (${status}): ${reason}`,
    noUserId: 'The sign-in token has no user id (sub)',
    deviceNotRegistered: (reason) => `Could not register the device: ${reason}. Run ${bin} login again.`,
    nameNotSet: (name, reason) => `Could not set the device name ${name}: ${reason}. Run ${bin} login again.`,
    signedInMeanwhile: 'This machine was signed in meanwhile. That sign-in was kept.',
    done: (who) => `Signed in as ${who}.`,
    next: 'Once online, this machine shows up in your Gugu devices.',
    serverRunning: 'Server is running and will pick up the account.',
    serverRunningPid: (pid) => `Server is running (pid ${pid}) and will pick up the account. Run ${bin} status for details.`,
    keeperRunning: (pid) => `The server keeper is already running (pid ${pid}). Run ${bin} status for details.`,
    startRequested: 'Server start requested.',
    startRequestedCheck: `Server start requested. Run ${bin} status to check its PID and version.`,
    backgroundNotStarted: 'The background server could not be started',
    serverNotStarted: (reason) => `Signed in, but the server could not be started: ${reason}. Run ${bin} start.`,
  },

  account: {
    unreachable: (email) => `Gugu server for ${email ?? 'this account'} is not running or is too old. Run ${bin} status to check.`,
    connectFailed: (email, reason) => `Could not connect to the Gugu server process of ${email ?? 'this account'}: ${reason}`,
    noAnswerInTime: 'The account process did not answer in time',
    protocolError: (reason) => `Protocol error: ${reason}`,
    refused: 'The account process refused this request',
    hungUp: 'The account process disconnected without answering',
    linkRefused: 'The account process refused the device connection (no reason given)',
    sshNotRecorded: (reason) => `Could not record that this machine uses Remote SSH: ${reason}`,
    notUpAfter: (seconds, detail) => `The account process did not start within ${seconds} seconds. ${detail}`,
    badTimeZone: 'The account’s time zone data is invalid. The resume notice was not sent',
    badResumeAnswer: 'The account process sent a resume answer that could not be read',
    resumeRefused: 'The account process did not accept the resume notice',
  },

  matchVersion: {
    rolledBack: (bad, back) => `${bad} failed to start; rolled back to ${back ?? 'the previous version'}`,
    unfinished: (version, outcome) => `The update to ${version} did not finish: ${outcome}`,
    noOutcome: (seconds) => `No result for this update request after ${seconds} seconds.`,
    notRunning: `Gugu server is not running. Run ${bin} start`,
    notPrepared: (version) => `${version} is not ready, or the restart was not confirmed. Wait until it is ready, then confirm restarting now.`,
  },
}

/**
 * `GUGU_LANG` (en or zh) is the language of the desktop app running this command over SSH. Otherwise `LC_ALL`,
 * `LC_MESSAGES`, `LANG`, in the order the C library reads them for messages.
 */
export function terminalLocale(env: NodeJS.ProcessEnv = process.env): SupportedLocale {
  if (env.GUGU_LANG === 'en') return 'en-US'
  if (env.GUGU_LANG === 'zh') return 'zh-CN'
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG
  return matchSupportedLocale(locale?.split(/[.@]/)[0]) === 'zh-CN' ? 'zh-CN' : 'en-US'
}

export function cliText(env: NodeJS.ProcessEnv = process.env): typeof zh {
  return terminalLocale(env) === 'zh-CN' ? zh : en
}
