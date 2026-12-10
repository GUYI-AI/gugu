import type { SessionMessageValues } from './locale-store';
import type { SessionMessageLookupKey } from './messages';

/**
 * Message-producing helpers outside React take the translator as a parameter,
 * so their copy re-renders with the provider and stays unit testable. The key
 * type is the shared lookup key — the same one `useSessionMessages` exposes — so
 * a count-bearing base key resolves to its `_one`/`_other` variants.
 */
export type ProjectsTranslate = (key: SessionMessageLookupKey, values?: SessionMessageValues) => string;

export const enUSProjectMessages = {

  // ── browser: toolbar ────────────────────────────────────────────────────
  'browser.back': 'Back',
  'browser.forward': 'Forward',
  'browser.stop': 'Stop',
  'browser.reload': 'Reload',
  'browser.urlLabel': 'Browser URL',
  'browser.urlPlaceholder': 'Search or enter URL',
  'browser.workspaceTabTitle': 'New tab',
  'browser.workspaceUrlPlaceholder': 'Search or enter URL',
  'browser.workspaceAddApp': 'Add App',
  'browser.workspaceDefaultTerminal': 'Default terminal',
  'browser.workspaceTerminalOptions': 'Terminal options',
  'browser.workspaceRecent': 'Recent',
  'browser.workspaceRecentEmpty': 'No recent items',
  'browser.workspaceRemoveRecent': 'Remove {label} from Recent',
  'browser.copyScreenshot': 'Copy page screenshot',
  'browser.actions': 'Browser actions',
  'browser.openExternally': 'Open in System Browser',
  'browser.forceReload': 'Force reload',
  'browser.openDevTools': 'Open DevTools',
  'browser.profile': 'Browser profile',
  'browser.isolatedPerTask': 'Isolated per agent',
  'browser.manageProfiles': 'Manage profiles…',
  'browser.zoom': 'Zoom',
  'browser.zoomOut': 'Zoom out',
  'browser.zoomIn': 'Zoom in',
  'browser.resetZoom': 'Reset zoom',
  'browser.fitToWidth': 'Fit page to panel',
  'browser.clearCookies': 'Clear cookies',
  'browser.clearCache': 'Clear cache',
  'browser.clearStorage': 'Clear browser storage',

  // ── browser: URL rejection (protocol reason mapped at the boundary) ─────
  'browser.urlRejected.empty': 'Enter a URL',
  'browser.urlRejected.fileUrl': 'File URLs are not enabled for this browser',
  'browser.urlRejected.protocol': 'This URL scheme is not supported',
  'browser.urlRejected.invalid': 'Enter a valid URL',

  // ── browser: pane, tab, start page, diagnostics ────────────────────────
  'browser.sessionUnavailable': 'Browser session unavailable',
  'browser.preparingSession': 'Preparing browser session',
  'browser.tabFallbackTitle': 'New tab',
  'browser.newPage': 'New page',
  'browser.localServers': 'Local servers',
  'browser.serverPort': 'Port {port}',

  // ── browser: toolbar action feedback ───────────────────────────────────
  'browser.screenshotCopied': 'Screenshot copied to clipboard',
  'browser.screenshotFailed': 'Could not capture screenshot',
  'browser.clearDataFailed': 'Could not clear browser data',
  'browser.clearDataFailedDetail': 'This browser tab is no longer open.',
  'browser.clearStorageTitle': 'Clear browser storage?',
  'browser.clearStorageDescription':
    'Clear sign-in sessions, cache, and website data for the browser profile “{profileLabel}”. All tabs using this profile will be signed out of websites. Other profiles are not affected.',
  'browser.clearStorageDescriptionDefault':
    'Clear sign-in sessions, cache, and website data for the default browser profile. All tabs using the default profile will be signed out of websites. Other profiles are not affected.',
  'browser.clearStorageDescriptionIsolated':
    'Clear sign-in sessions, cache, and website data for this isolated browser profile. Tabs sharing this isolated profile will be signed out of websites. Other profiles are not affected.',
  'browser.clearStorageConfirm': 'Clear Storage',

  // ── browser: load errors (Chromium ERR_* / numeric code stay raw) ───────
  'browser.assistantOperatingIdentity': '{name} is operating',
  'browser.assistantPauseAction': 'Ask to pause',
  'browser.assistantContinueAction': 'Continue',
  'browser.assistantNameFallback': 'This session’s Agent',
  'browser.assistantPauseHint': 'Send a pause request to {name}',
  'browser.assistantContinueHint': 'Ask {name} to continue',
  'browser.assistantPauseMessage': 'Please pause your actions on this browser page and wait until I ask you to continue.',
  'browser.assistantContinueMessage': 'Please continue working on this browser page.',
  'browser.assistantMessageFailed': 'Could not send the request. Try again.',
  'browser.loadError.code': 'Error {code}',
  'browser.loadError.fallbackHost': 'This site',
  'browser.loadError.unreachable': "This site cannot be reached",
  'browser.loadError.nameNotResolved': "{host}'s server IP address could not be found.",
  'browser.loadError.connectionRefused': '{host} refused to connect.',
  'browser.loadError.timedOut': '{host} took too long to respond.',
  'browser.loadError.connectionInterrupted': 'The connection to {host} was interrupted.',
  'browser.loadError.addressUnreachable': '{host} is unreachable.',
  'browser.loadError.noInternetHeading': 'No internet',
  'browser.loadError.noInternetDetail': 'You appear to be offline.',
  'browser.loadError.networkChanged': 'Your network connection changed.',
  'browser.loadError.insecureHeading': "This site cannot provide a secure connection",
  'browser.loadError.insecureDetail': '{host} sent an invalid response.',
  'browser.loadError.certHeading': 'Your connection is not private',
  'browser.loadError.certDetail': "{host}'s security certificate is not trusted.",
  'browser.loadError.invalidUrl': "The web address is not valid.",
  'browser.loadError.genericDetail': '{host} could not be loaded.',

  // ── projects: home, titlebar and view shell ────────────────────────────
  'projects.home.hero': 'What would you like to do in {projectName}?',
  // ── sample project (#709) ───────────────────────────────────────────────
  'projects.sample.name': 'Weekend in Hangzhou',
  'projects.sample.tag': 'Sample',
  'projects.sample.convert.working': 'Turning the sample into your group…',
  'projects.sample.convert.noAgent': 'No agent is installed yet. Select one below the input box to install it. You can send once installation finishes.',
  'projects.sample.convert.installing': 'Installing {agents}. You can send once it is ready.',
  'projects.sample.convert.noDirectory': 'No default folder location is set. Set one in Settings, then send again.',
  'projects.sample.convert.noFreeFolder':
    'The default folder location already has “{name}” and every numbered copy of it. Move or rename one of them, then send again.',
  'projects.sample.convert.create': 'The group was not created. Make sure the default folder location exists and can be written to, then send again.',
  'projects.sample.convert.files': "The sample's files were not written into the folder. Make sure that folder can be written to, then send again.",
  'projects.sample.convert.group': 'The group was not created. Check your connection, then send again.',
  'projects.sample.convert.row': 'The group was created but has not appeared in your chats yet. Send again later.',
  'projects.sample.convert.record': "Your account's record of the sample could not be read or saved. Check your connection, then send again.",
  'projects.sample.convert.open':
    'The group was created but could not be opened. Send again; if that does not work, open the group from the sidebar and send your message there.',
  'projects.sample.dismissFailed': 'The sample group was not removed from your account',
  'projects.sample.dismissFailedHint': 'If it shows up in the sidebar again, right-click it and choose Remove sample group.',
  'projects.sample.handoffContext':
    'This group started as the sample group “{name}”. Its original request was:\n\n{request}\n\n{files}, written for that request, are already in the group\'s folder.',
  'projects.sample.remove': 'Remove sample group',
  'projects.sample.removeFailed': 'Could not remove sample group',
  'projects.sample.removeConfirm': 'Remove the sample group from your list? It cannot be brought back.',
  'projects.sample.taskDetail': 'Task',
  'projects.sample.taskDone': 'Done',
  'projects.sample.taskSteps': 'Steps',
  'projects.sample.taskFiles': 'Delivered files',
  'projects.sample.closePane': 'Close',
  'projects.sample.searched': 'Searched',
  'projects.sample.wrote': 'Wrote {files}',
  'projects.sample.shared': 'Shared in the group: {files}',
  'projects.sample.posted': 'Replied in the group',
  // 卡片头「N 个文件夹 · N 个会话」:两个数各自取单复数,再拼起来(❌「1 folders」)。


  // ── projects: mount failure panels ─────────────────────────────────────

  // ── projects: pending creation ─────────────────────────────────────────

  // ── projects: directory browser ────────────────────────────────────────

  // ── projects: directory tree (web local folder picker) ────────────────
  'projects.dirTree.homeUnavailable': 'Could not find the home directory on the host',
  // 原属 projects.remote.*,那一组随 #5058「下线远程项目入口」一起删了。文案一字不改地搬过来:
  // 「使用现有文件夹」用的就是这一句,它与远程无关,只是当初共用了那个目录浏览器。

  // ── projects: GitHub account select ────────────────────────────────────
  // "GitHub CLI" and "OAuth" are proper nouns and stay verbatim.
  'projects.github.sourceDeviceFlow': 'Device flow',
  'projects.github.sourceSavedToken': 'Saved token',
  'projects.github.default': 'Default',

  // ── projects: creation entry points ────────────────────────────────────

  // ── projects: delete confirmation ──────────────────────────────────────

  // ── projects: task list ────────────────────────────────────────────────

  // ── projects: pull requests ────────────────────────────────────────────
  // PR titles, branches, numbers and author logins are raw GitHub data.

} as const;

type ProjectMessageKey = keyof typeof enUSProjectMessages;

export const zhCNProjectMessages: Record<ProjectMessageKey, string> = {

  // ── browser: toolbar ────────────────────────────────────────────────────
  'browser.back': '后退',
  'browser.forward': '前进',
  'browser.stop': '停止',
  'browser.reload': '重新加载',
  'browser.urlLabel': '浏览器地址',
  'browser.urlPlaceholder': '搜索或输入网址',
  'browser.workspaceTabTitle': '新标签页',
  'browser.workspaceUrlPlaceholder': '搜索或输入网址',
  'browser.workspaceAddApp': '添加应用',
  'browser.workspaceDefaultTerminal': '默认终端',
  'browser.workspaceTerminalOptions': '终端选项',
  'browser.workspaceRecent': '最近',
  'browser.workspaceRecentEmpty': '暂无最近打开的文件夹',
  'browser.workspaceRemoveRecent': '从最近打开中移除 {label}',
  'browser.copyScreenshot': '复制网页截图',
  'browser.actions': '浏览器操作',
  'browser.openExternally': '在系统浏览器中打开',
  'browser.forceReload': '强制重新加载',
  'browser.openDevTools': '打开开发者工具',
  'browser.profile': '浏览器配置',
  'browser.isolatedPerTask': '每个智能体独立',
  'browser.manageProfiles': '管理配置…',
  'browser.zoom': '缩放',
  'browser.zoomOut': '缩小',
  'browser.zoomIn': '放大',
  'browser.resetZoom': '重置缩放',
  'browser.fitToWidth': '适应面板宽度',
  'browser.clearCookies': '清除 Cookie',
  'browser.clearCache': '清除缓存',
  'browser.clearStorage': '清除浏览器存储',

  // ── browser: URL rejection (protocol reason mapped at the boundary) ─────
  'browser.urlRejected.empty': '请输入网址',
  'browser.urlRejected.fileUrl': '此浏览器未启用 file 网址',
  'browser.urlRejected.protocol': '不支持该网址协议',
  'browser.urlRejected.invalid': '请输入有效的网址',

  // ── browser: pane, tab, start page, diagnostics ────────────────────────
  'browser.sessionUnavailable': '浏览器会话不可用',
  'browser.preparingSession': '正在准备浏览器会话',
  'browser.tabFallbackTitle': '新标签页',
  'browser.newPage': '新建页面',
  'browser.localServers': '本地服务',
  'browser.serverPort': '端口 {port}',

  // ── browser: toolbar action feedback ───────────────────────────────────
  'browser.screenshotCopied': '截图已复制到剪贴板',
  'browser.screenshotFailed': '无法截图',
  'browser.clearDataFailed': '无法清除浏览器数据',
  'browser.clearDataFailedDetail': '这个浏览器页签已经关闭。',
  'browser.clearStorageTitle': '清除浏览器存储？',
  'browser.clearStorageDescription':
    '清除浏览器配置「{profileLabel}」的网站登录状态、缓存和网站数据。使用此配置的所有标签页将退出网站登录，其他配置不受影响。',
  'browser.clearStorageDescriptionDefault':
    '清除默认浏览器配置的网站登录状态、缓存和网站数据。使用默认配置的所有标签页将退出网站登录，其他配置不受影响。',
  'browser.clearStorageDescriptionIsolated':
    '清除当前独立浏览器配置的网站登录状态、缓存和网站数据。共用此独立配置的标签页将退出网站登录，其他配置不受影响。',
  'browser.clearStorageConfirm': '清除存储',

  // ── browser: load errors (Chromium ERR_* / numeric code stay raw) ───────
  'browser.assistantOperatingIdentity': '{name} 正在操作',
  'browser.assistantPauseAction': '请暂停',
  'browser.assistantContinueAction': '继续',
  'browser.assistantNameFallback': '当前会话的 Agent',
  'browser.assistantPauseHint': '向 {name} 发送暂停请求',
  'browser.assistantContinueHint': '请 {name} 继续操作',
  'browser.assistantPauseMessage': '请暂停操作这个浏览器网页，等我说继续。',
  'browser.assistantContinueMessage': '请继续操作这个浏览器网页。',
  'browser.assistantMessageFailed': '请求未能发送，请重试。',
  'browser.loadError.code': '错误 {code}',
  'browser.loadError.fallbackHost': '该站点',
  'browser.loadError.unreachable': '无法访问此网站',
  'browser.loadError.nameNotResolved': '找不到 {host} 的服务器 IP 地址。',
  'browser.loadError.connectionRefused': '{host} 拒绝了连接。',
  'browser.loadError.timedOut': '{host} 响应时间过长。',
  'browser.loadError.connectionInterrupted': '与 {host} 的连接被中断。',
  'browser.loadError.addressUnreachable': '无法连接到 {host}。',
  'browser.loadError.noInternetHeading': '无网络连接',
  'browser.loadError.noInternetDetail': '你似乎已离线。',
  'browser.loadError.networkChanged': '你的网络连接已改变。',
  'browser.loadError.insecureHeading': '此网站无法提供安全连接',
  'browser.loadError.insecureDetail': '{host} 返回了无效的响应。',
  'browser.loadError.certHeading': '你的连接不是私密连接',
  'browser.loadError.certDetail': '{host} 的安全证书不受信任。',
  'browser.loadError.invalidUrl': '该网址无效。',
  'browser.loadError.genericDetail': '无法加载 {host}。',

  // ── projects: home, titlebar and view shell ────────────────────────────
  'projects.home.hero': '要在 {projectName} 中做什么？',
  'projects.sample.name': '周末去杭州',
  'projects.sample.tag': '示例',
  'projects.sample.convert.working': '正在将示例变成你的群…',
  'projects.sample.convert.noAgent': '尚未安装智能体。请在输入框下方选择一个进行安装，安装完成后可发送。',
  'projects.sample.convert.installing': '正在安装 {agents}，安装完成后可发送。',
  'projects.sample.convert.noDirectory': '尚未设置默认文件夹位置。请在设置中设置后重新发送。',
  'projects.sample.convert.noFreeFolder': '默认文件夹位置中「{name}」及其所有编号副本均已存在。请移动或重命名其中一个，然后重新发送。',
  'projects.sample.convert.create': '群创建失败。请确认默认文件夹位置存在且可写入，然后重新发送。',
  'projects.sample.convert.files': '无法将示例文件写入文件夹。请确认该文件夹可写入，然后重新发送。',
  'projects.sample.convert.group': '群创建失败。请检查网络后重新发送。',
  'projects.sample.convert.row': '群已创建，但尚未出现在对话列表中。请稍后重新发送。',
  'projects.sample.convert.record': '无法读取或保存账号中的示例记录。请检查网络后重新发送。',
  'projects.sample.convert.open': '群已创建，但无法打开。请重新发送；如仍失败，请从侧栏打开该群并在其中发送消息。',
  'projects.sample.dismissFailed': '无法从你的账号中移除示例群',
  'projects.sample.dismissFailedHint': '如果它再次出现在侧栏中，请右键点击并选择「移除示例群」。',
  'projects.sample.handoffContext':
    '这个群是从示例群「{name}」变来的。示例里最初的请求是：\n\n{request}\n\n按这个请求写好的 {files} 已经在群的文件夹里了。',
  'projects.sample.remove': '移除示例群',
  'projects.sample.removeFailed': '无法移除示例群',
  'projects.sample.removeConfirm': '从列表里移除示例群？移除后无法找回。',
  'projects.sample.taskDetail': '任务',
  'projects.sample.taskDone': '已完成',
  'projects.sample.taskSteps': '执行步骤',
  'projects.sample.taskFiles': '交付的文件',
  'projects.sample.closePane': '关闭',
  'projects.sample.searched': '搜索了',
  'projects.sample.wrote': '写了 {files}',
  'projects.sample.shared': '发到群里：{files}',
  'projects.sample.posted': '在群里回复',


  // ── projects: mount failure panels ─────────────────────────────────────

  // ── projects: pending creation ─────────────────────────────────────────

  // ── projects: directory browser ────────────────────────────────────────

  // ── projects: directory tree (web local folder picker) ────────────────
  'projects.dirTree.homeUnavailable': '找不到宿主的家目录',

  // ── projects: GitHub account select ────────────────────────────────────
  // "GitHub CLI" and "OAuth" are proper nouns and stay verbatim.
  'projects.github.sourceDeviceFlow': '设备流',
  'projects.github.sourceSavedToken': '已保存的令牌',
  'projects.github.default': '默认',

  // ── projects: creation entry points ────────────────────────────────────

  // ── projects: delete confirmation ──────────────────────────────────────

  // ── projects: task list ────────────────────────────────────────────────

  // ── projects: pull requests ────────────────────────────────────────────
  // PR titles, branches, numbers and author logins are raw GitHub data.

};
