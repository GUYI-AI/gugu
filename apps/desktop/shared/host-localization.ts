import { SUPPORTED_LOCALES, type SupportedLocale } from './locale'

// @@@host-system-languages — 宿主真实系统语言列表的同步取值通道(sendSync)。renderer 在首帧之前
// (preload 加载时)就要拿到它,所以是同步的:异步 IPC 会让第一帧退回 navigator 语言、再闪换成宿主语言,
// 违反 localization spec「首帧跟随宿主语言、不闪换」。main 侧答以 app.getPreferredSystemLanguages()。
export const HOST_SYSTEM_LANGUAGES_CHANNEL = 'host-locale:get-system-languages'

export interface WindowChromeLabels {
  minimize: string
  maximize: string
  restore: string
  close: string
}

const HOST_CATALOG = {
  'zh-CN': {
    browserFeedback: {
      operating: '正在操作网页',
      finished: '网页操作已结束',
      running: {
        move: '正在移动光标', scroll: '正在滚动', click: '正在点击', type: '正在输入',
        key: '正在按键', navigate: '正在打开网页', reload: '正在刷新网页', view: '正在查看网页',
      },
      done: {
        move: '已移动光标', scroll: '已滚动', click: '已点击', type: '已输入',
        key: '已按键', navigate: '已打开网页', reload: '已刷新网页', view: '已查看网页',
      },
    },
    /** 账号的会话进程起不来时窗口上那张错误单(account-process/account-process-host.ts)。 */
    accountProcess: {
      title: '这个账号的任务没能启动',
      previousRunning: { title: '上一个账号还没停下来', detail: '它一停，这个账号就会自动打开。如果一直没好，请重启电脑。' },
    },
    fatalBoot: {
      title: '咕咕无法启动：任务页启动失败',
      appDirectoryInUse: 'App 目录正被别的程序占用，没能移动。请关闭占用它的程序，然后重启 Gugu。',
    },
    /** 主进程答给界面、界面原样显示的那一句(electron/main.ts、model-access.ts、macDmgUpdater.ts)。 */
    hostErrors: {
      agentNotOnDevice: '这个智能体不在当前设备上运行。',
      modelSessionUnknown: '模型默认已更新，但暂时无法确定该智能体的当前会话（{detail}）。请稍后重试。',
      modelRuntimeUnavailable: '模型默认已更新，但任务页运行时不可用，当前会话未能切换。',
      agentRuntimeNotConnected: '智能体运行时尚未连接。',
      engineWithoutGuguModels: '这个智能体的引擎不支持咕咕提供的模型。',
      guguModelNotOpen: '这个咕咕模型尚未对当前智能体开放（{model} / {protocol}）。',
      membershipRequired: '咕咕 {model} 需要开通会员。',
      sessionRuntimeUnavailable: '任务页运行时不可用。',
      linkedSessionMissing: '映射的任务或会话已不存在。',
      updateFilesMissing: '没有可用的更新文件信息，请先检查更新。',
      updateOpenFailed: '无法打开安装包：{detail}',
      updateUnsupportedArch: '不支持此 Mac 的架构 {arch}，安装包只有 arm64 和 x64 两种。',
      updateInstallerMissing: '更新清单中没有 {arch} 架构的安装包（{files}）。',
    },
    /** 密码本(electron/password-vault)。pullTitle = 另一台设备申请用这里的密码时的系统通知;verifyReason 由 macOS 拼进指纹框。 */
    passwordVault: {
      pullTitle: '「{device}」想用你的密码',
      pullNewDevice: '新设备',
      pullBody: '打开咕咕，核对两台设备上的数字。',
      verifyReason: '查看已保存的密码',
    },
    tray: {
      tooltip: '咕咕',
      show: '打开咕咕',
      quit: '退出咕咕',
    },
    /** mac 菜单栏「咕咕」那一栏里自己加的项(其余是系统 role,系统自己翻)。 */
    appMenu: {
      settings: '设置…',
    },
    fileViewerMenu: {
      copy: '复制', cite: '引用', comment: '评论', selectAll: '全选', quoteFile: '引用整个文件',
      undo: '撤销', redo: '重做', cut: '剪切', paste: '粘贴',
    },
    fileActions: {
      finder: '在访达中显示', explorer: '在文件资源管理器中显示', manager: '在文件管理器中显示',
      download: '下载', saveAs: '另存为…', open: '打开方式', path: '复制本机路径',
      unavailable: '暂时无法读取这份文件', changed: '文件已变化，请重新打开菜单',
    },
    /** A resource's two links (resource-actions.ts), in every menu that offers them: the host's, the phone's and an App's file menu. */
    resourceActions: { 'copy-resource-url': '复制咕咕 URL', 'send-resource-url': '复制 URL 并发给…' },
    notifications: {
      closeToTray: {
        title: '咕咕 仍在后台运行',
        body: '点击咕咕图标或重新打开应用以恢复窗口；如需退出，请在图标菜单中选择「退出咕咕」。',
      },
      authExpired: {
        title: '咕咕登录已失效，请在该设备重新登录',
        body: '该设备的咕咕会话已失效，已停止上线；重新登录后会自动恢复。',
      },
    },
    windowChrome: {
      minimize: '最小化',
      maximize: '最大化',
      restore: '还原',
      close: '关闭',
    },
    album: {
      saved: '已保存到相册',
    },
    barcodeScan: {
      hint: '将二维码放入框内',
      cancel: '取消',
    },
    /** 安卓通知渠道名 —— 用户在系统「设置 → 应用 → 咕咕 → 通知」的类别列表里看到的名字(product spec)。 */
    notificationChannels: {
      alerts: '消息',
      quiet: '静音消息',
      backgroundWatch: '后台运行',
      phoneAgent: '手机智能体',
    },
    /** 安卓那张合起来的消息卡:所有会话的新消息一张卡,标题是总数,展开后的小字是来自几个会话;群那一行写谁说的。{count}、{author}、{body} 由原生填。 */
    chatCard: {
      messagesOne: '{count} 条新消息',
      messagesOther: '{count} 条新消息',
      conversationsOne: '来自 {count} 个会话',
      conversationsOther: '来自 {count} 个会话',
      authorSaid: '{author}：{body}',
      unsureOne: '{count} 个会话有新消息',
      unsureOther: '{count} 个会话有新消息',
    },
    /**
     * 「后台守着」那条常驻通知的第二行(product spec)。标题由渲染层给(在看管几台机器),
     * 这一行回答「它凭什么常驻在我的通知栏里」—— 说给用户的好处,不说前台服务这类机制。
     * ⚠️ 必须给:不给的话插件会填它自带的默认句 "App will start faster" ——
     * 一句英文,而且讲的是它作者关心的事(2026-09-16 在模拟器通知栏里实际看到)。
     */
    backgroundWatch: {
      text: '有人需要你回复时及时通知你',
    },
    /**
     * 会话页那一侧(electron/session/main)写给人看的字,由宿主整块注入(session/main/core/host-copy.ts)。
     * @@@5301 agentNotifications = 会话页 agent 的系统通知正文(agent-hooks/notification.ts),与上面 notifications
     * 那条(聊天/托盘)彼此独立。integrations / sessionOptions = 设备答给界面、界面原样显示的那一句(设备说的话,
     * 用设备的语言)。
     */
    sessionHost: {
      finderFailed: '无法在访达中显示文件，请确认访达可以正常打开。',
      /** 密码卡的结果,咕咕系统交给发起请求的 agent;会话里人也看得到。id 不进正文(放投递的上下文格)。 */
      passwordRequest: {
        filled: '本人已在卡片上填好，值已填进你标签页里的输入框，不会返回给你。现在按页面上的按钮（登录、保存）继续，再看结果。',
        unavailable: '代填没有完成：页面可能已经变了。确认标签页还在那个页面后，需要时重新发起。',
        approved: '你的代填请求已获本人批准。现在用 password_fill 的 action=start 加 requestId 登录。',
        rejected: '你的代填请求被本人拒绝。这次请求已结束，不要继续使用；需要时重新发起。',
        expired: '你的代填请求已过期，本人没有处理。这次请求已结束，不要继续使用；需要时重新发起。',
        invalidated: '你的代填请求已失效。这次请求已结束，不要继续使用；需要时重新发起。',
        cancelled: '你的代填请求已取消。这次请求已结束，不要继续使用；需要时重新发起。',
      },
      passwordSave: {
        saved: '你的密码保存请求有结果了：本人已保存。以后用 password_credentials 里的这条 credentialId；保存的值不会返回给你。',
        rejected: '你的密码保存请求有结果了：本人拒绝保存。不要再次请求，除非本人主动要求。',
        expired: '你的密码保存请求有结果了：这次保存请求已过期，本人没有处理。需要时重新发起。',
        invalidated: '你的密码保存请求有结果了：这次保存请求已失效。需要时重新发起。',
      },
      /** @@@link-menu — the rows every link's menu offers (src/session/shared/link-menu.ts). */
      linkMenu: { openInApp: '在咕咕浏览器中打开', openInSystem: '在系统浏览器中打开', copyLink: '复制链接' },
      agentNotifications: {
        needsApproval: '智能体需要你批准',
        needsAnswer: '智能体正在等待你回答',
      },
      integrations: {
        notCommandLine: '这个应用不使用命令行连接。',
        notImplemented: '这个集成尚未在这台设备上实现，请选择其他设备。',
        integrityFailed: '下载的工具校验未通过，请重试安装。',
        permissionDenied: '没有权限访问集成工具的目录，请检查目录权限后重试。',
        diskFull: '磁盘空间不足，请清理后重试。',
        secureStorage: '无法保存授权信息，请检查安全存储后重试。',
        timeout: '连接超时，请检查网络后重试。',
        installFailed: '集成工具安装失败，请检查网络后重试。',
        installFailedRetry: '集成工具安装失败，请重试。',
        loginStartFailed: '未能启动授权，请检查网络后重新连接。',
        verifyFailed: '未能确认授权状态，请重新连接。',
        connectionCancelled: '本次连接已取消。',
        noPendingAuthorization: '没有正在进行的授权，请重新连接。',
        authorizationCancelled: '授权已取消。',
        authorizationExpired: '授权已过期，请重新连接。',
        authorizationIncomplete: '尚未完成授权，请重新连接。',
        feishuPersonalUnconfirmed: '飞书未能确认个人账号的授权，请重新连接。',
        authorizationInvalid: '授权已失效，请重新连接。',
      },
      sessionOptions: {
        noRuntime: '这台机器上没有运行中的 ACP 会话，无法修改选项。',
        notRunning: '这条会话未在运行，运行后才能修改选项。',
        fastUnsupported: '当前模型不支持 Fast 模式。',
        permissionRestart: '权限未更改。请在运行智能体的电脑上打开会话，切换权限并确认重启。',
        dimensionUnsupported: '这条会话没有可修改的选项：{dimension}。',
        valueUnavailable: '{value} 不在可选清单中。',
        failedWithoutReason: '修改选项失败，provider 未说明原因。',
      },
    },
    /** #6387 点了一条 gugu://ext 链接却没打开时,告诉人为什么。{name} = 扩展名(没装时是它的 id)。 */
    appLinks: {
      title: '无法打开链接',
      notInstalled: '此链接需要打开 App「{name}」,但该 App 未安装。',
      disabled: '此链接需要打开「{name}」,但它已停用。请在左栏「App」中启用。',
      noSuchTab: '「{name}」中没有此链接指向的页面,链接可能来自其他版本。',
      noSession: '此链接需要在任务中打开「{name}」,但该任务不在这台电脑上。',
      openFailed: '无法打开「{name}」:{detail}',
    },
    // What the agent host on a phone says to its owner. `questions`: what an action asks before it goes ahead, on the task
    // page or relayed as it is by an agent elsewhere.
    phoneHost: {
      projectName: '手机任务',
      agentName: '手机智能体',
      newAgentName: '手机任务智能体',
      platformModelsOnly: '手机宿主当前只支持咕咕平台模型',
      disconnected: '手机宿主连接已断开，正在重新连接',
      notReady: '手机宿主尚未就绪',
      notReadyRetry: '手机宿主尚未就绪，请稍后重试',
      stopped: '手机宿主已停止',
      taskCancelled: '任务已取消',
      phoneTaskCancelled: '手机任务已取消',
      agentNotOnThisPhone: '此智能体当前不属于这个账号或这台手机，已停止执行；本机任务和历史已保留。',
      agentGone: '这台手机已不再持有该智能体',
      phoneAgentsOnly: '这台手机只能创建手机智能体',
      deviceMismatch: '手机设备登记信息与当前宿主不一致',
      interrupted: '手机运行进程中断，执行结果尚未确认；请检查结果后重新发起任务。',
      accessChanged: '手机数据授权已改变，旧记录已隐藏。可以发送新的任务。',
      recordUnreadable: '这条手机任务记录暂时无法读取，请重试；不会用摘要冒充完整转录',
      recordChanged: '手机任务上下文已更新，请重新读取时间线',
      modelRetrying: '模型请求正在重试',
      summaryRetrying: '上下文整理请求正在重试',
      modelRecovered: '模型请求已恢复',
      modelNotRecovered: '模型重试未恢复',
      retryAttempt: '第 {attempt}/{max} 次，等待 {delay} 毫秒。',
      retryEnded: 'Pi 已结束第 {attempt} 次重试。',
      modelProtocol: '平台模型返回了手机智能体不支持的协议',
      modelNotHttps: '平台模型地址必须使用 HTTPS',
      modelTicketInvalid: '平台模型票据有效期无效',
      modelRenewalInvalid: '平台模型续期有效期无效',
      taskGone: '这条手机任务不存在',
      taskChanged: '手机任务上下文已改变，请发送新的任务',
      retryInterruptedOnly: '只能重试已中断的手机任务',
      taskEmpty: '请先填写任务内容',
      commentsInvalid: '评论无效',
      attachmentsInvalid: '附件无效',
      sendUnconfirmed: '原消息尚在确认，不能更换内容',
      sendChanged: '同一个发送请求不能更换任务内容，请先重试原消息',
      commandUnsupported: '手机智能体还不支持这个命令',
      modelOnly: '手机智能体当前只提供模型选择，权限由手机能力授权控制',
      guguModelsOnly: '手机智能体当前只支持咕咕平台模型',
      chooseModel: '请选择可用的平台模型',
      queueChanged: '队列已变化，请重新读取后排序',
      notQueued: '这条消息已不在队列中',
      queuedEmpty: '排队消息不能为空',
      queuedEditing: '请先完成这条排队消息的编辑',
      callerOutdated: '请更新发起调用的那台电脑上的咕咕',
      callerInvalid: '发起调用的一端版本太旧或连接信息无效',
      skillsMax: '每个任务最多配置 {count} 个 Skill',
      skillsTotal: 'Skill 配置总量不能超过 {count} 字节',
      skillsUnreadable: '已保存的 Skill 配置无法读取：{reason}',
      skillsOwnerOnly: '只能由主人在这台手机的 Skill 设置界面保存配置',
      skillsBusy: '任务正在运行、排队或等待确认，请结束或取消后再修改 Skill',
      skillsConflict: 'Skill 已在另一处改变，请重新读取后再保存',
      skillsSaveFailedBoth: 'Skill 保存及旧配置恢复均失败，请检查手机存储并重新打开核对配置',
      skillsSaveFailed: 'Skill 未能保存，请检查手机存储后重试',
      questions: {
        // A quoted value keeps its own quotes as the nested ones, so it cannot close ours and go on as our words.
        quotes: ['「」', '『』'],
        eventCreate: '要在手机日历里建「{title}」({when})吗?',
        months: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
        day: '{month}{day}日',
        dayWithYear: '{year}年{month}{day}日',
        dayTime: '{day} {time}',
        allDayOn: '{date} 全天',
        eventUpdate: '要改手机日历里的这条日程吗:{changes}?',
        changeSeparator: ',',
        changeTitle: '标题改成「{value}」',
        changeStart: '开始改到 {value}',
        changeEnd: '结束改到 {value}',
        changeLocation: '地点改成「{value}」',
        changeNotes: '改备注',
        eventDelete: '要删掉手机日历里的这条日程吗?',
        location: '要读一下手机现在的位置吗?',
        doNotDisturb: {
          off: '要把手机改成「关闭勿扰」吗?',
          priority: '要把手机改成「勿扰(只放行重要的人和闹钟)」吗?',
          alarms: '要把手机改成「只响闹钟」吗?',
          silent: '要把手机改成「完全静音」吗?',
        },
        validUntil: '确认有效期至 {time}',
        approve: '允许这一次',
        cancel: '取消',
        onlyOnPhone: '手机操作需要主人在这台手机的任务页确认，其他智能体不能代替主人批准',
        invalidOption: '这条手机操作的确认选项无效',
        notThisTask: '这条手机操作不属于当前主人和任务上下文',
      },
    },
    /**
     * @@@touchid-passkey 内置浏览器的 Touch ID 通行密钥(electron/macWebAuthn.ts)。touchIdReason 由 macOS 拼进系统指纹框:
     * 「"咕咕"正在尝试<这一句>」,`$1` 换成网站域名。chooseAccount = 同一网站存着多把时让人选。
     */
    webAuthn: {
      touchIdReason: '在 $1 上验证你的身份',
      chooseAccount: {
        message: '用哪个账号登录 {site}?',
        detail: '这台 Mac 上的咕咕里存着 {site} 的多把通行密钥。',
        cancel: '取消',
      },
    },
    /** 主窗口的页面几分钟内连着崩了好几次、不再自动重新载入时,当面说的话(electron/renderer-crash-recovery.ts)。{count} = 次数。 */
    rendererCrash: {
      title: '咕咕的界面反复出错',
      detail: '界面在几分钟内连续崩溃了 {count} 次,已停止自动重新载入。',
      reload: '重新载入',
      quit: '退出咕咕',
    },
    updateRestart: {
      title: '重启更新？',
      one: '{count} 个正在运行的任务会被中断。',
      other: '{count} 个正在运行的任务会被中断。',
      unknown: '正在运行的任务会被中断。',
      restart: '现在重启',
      later: '稍后',
    },
    /**
     * 设置 → 设备控制里点「连接」没成时的原因(electron/device-actions):界面原样显示,智能体申请连接时也会读到。
     * 权限名、文件夹名照 macOS 系统设置里的写法。
     */
    deviceActions: {
      componentsMissing: '这台电脑上的咕咕缺原生组件（安装包不完整），请重新安装咕咕',
      openedSettings: '{message}(已打开系统设置里对应的那一页)',
      permissions: { calendar: '日历', reminders: '提醒事项', contacts: '通讯录' },
      permissionPending: 'macOS 尚未响应：请在这台电脑的系统弹窗中允许咕咕使用「{permission}」，然后再次点击「连接」',
      permissionDenied: 'macOS 未允许咕咕使用「{permission}」：请在 系统设置 → 隐私与安全性 → {permission} 中开启咕咕，然后再次点击「连接」',
      locationOff: '这台 Mac 的「定位服务」总开关是关的：去 系统设置 → 隐私与安全性 → 定位服务 把它打开、并允许咕咕，再点一次「连接」',
      locationPending: 'macOS 没有给出答复（可能根本没弹出定位授权框）。如果这台电脑上弹了窗，点「允许」后再点一次「连接」；没看到弹窗的话，去 系统设置 → 隐私与安全性 → 定位服务，找到咕咕并打开，再点一次「连接」',
      locationDenied: 'macOS 没允许咕咕使用定位：去 系统设置 → 隐私与安全性 → 定位服务 里打开咕咕，再点一次「连接」',
      folders: { 'files.desktop': '桌面', 'files.documents': '文稿', 'files.downloads': '下载', 'files.other': '个人文件夹' },
      folderDenied: 'macOS 没允许咕咕访问「{folder}」文件夹：去 系统设置 → 隐私与安全性 → 文件与文件夹 → 咕咕，打开「{folder}文件夹」，再点一次「连接」',
      homeFolderDenied: 'macOS 没让咕咕读个人文件夹（{path}）：去 系统设置 → 隐私与安全性 → 完全磁盘访问权限 里打开咕咕，再点一次「连接」',
      folderMissing: '这台电脑上没有「{folder}」文件夹（{path}）',
      folderUnreadable: '读不了「{folder}」文件夹：{detail}',
      shortcutsUnreadable: '读不到快捷指令：{detail}',
      testNotification: { title: '咕咕', body: '这台电脑可以收到助理发来的通知了' },
      helper: {
        notFound: '{message}(找不到 {path})',
        failed: '{method} 失败',
        exited: '咕咕的原生助手意外退出了({reason}),这次没做成',
        notStarted: '咕咕的原生助手起不来:{detail}',
        timeout: '{method} 超过 {seconds} 秒没回',
        cancelled: '已取消',
        quitting: '咕咕正在退出',
      },
    },
    /** 请求没得到回答时的那一句(electron/foundation/egress):任务里、工具结果里都原样显示,智能体也读它。 */
    egress: {
      proxyAuth: '代理要求登录，咕咕暂不支持需要认证的代理。请换一个不需要认证的代理，或在代理软件里放行咕咕后再试。',
      tls: '咕咕连上了服务器，但证书校验没通过（常见于会解密 HTTPS 的代理或安全软件）。请把它的根证书装进系统信任库，或关掉 HTTPS 解密后再试。',
      proxy: '咕咕连不上配置的代理。请检查代理软件和系统代理设置后再试。',
      unreachable: '咕咕连不上服务器（网络或代理有问题），这次调用没有得到回答。请检查网络或代理设置后再试。',
      modelNoAnswer: '模型请求未获得响应，请查看任务日志。',
    },
    /** 换账号会停下正在跑的任务,先问:正文与重启更新同一句。 */
    accountSwitch: { title: '切换账号？', restart: '切换', later: '取消' },
    terminalStillRunning: {
      title: '还在原来的账号',
      detail: '“{name}”里的 Claude 停不下来。请在它的终端里结束 Claude，再试一次。',
      failed: '没能停下这个账号终端里的 Claude。请再试一次；还是不行，就重启咕咕。',
    },
    sessionPlatform: {
      /**
       * 会话跑到一半、咕咕额度的凭据签不出来时,agent 自己界面上显示的那一句(claude 显示为
       * `apiKeyHelper failed: exited 1: <这一句>`,codex / opencode 显示为请求被拒的原因)。
       * 句首带「咕咕」:这一行夹在 agent 自己的报错里,得让人认得出是谁说的。
       */
      credentialUnavailable: {
        signedOut: '咕咕:登录已失效。请在咕咕中重新登录后重新发送',
        modelUnavailable: '咕咕:该模型当前不可用。请切换模型后重新发送',
        membership: '咕咕:当前使用的咕咕模型需要开通会员。请切换模型或开通会员后重新发送',
        unreachable: '咕咕:无法连接咕咕服务。请稍后重新发送',
        serviceUnavailable: '咕咕:咕咕服务出错。请稍后重新发送',
      },
    },
  },
  'en-US': {
    browserFeedback: {
      operating: 'Working in the page',
      finished: 'Finished working in the page',
      running: {
        move: 'Moving the pointer', scroll: 'Scrolling', click: 'Clicking', type: 'Typing',
        key: 'Pressing a key', navigate: 'Opening the page', reload: 'Reloading the page', view: 'Reading the page',
      },
      done: {
        move: 'Moved the pointer', scroll: 'Scrolled', click: 'Clicked', type: 'Typed',
        key: 'Pressed a key', navigate: 'Opened the page', reload: 'Reloaded the page', view: 'Read the page',
      },
    },
    accountProcess: {
      title: "This account's tasks could not start",
      previousRunning: { title: 'The previous account is still stopping', detail: 'This account opens by itself once it has stopped. If that never happens, restart the computer.' },
    },
    fatalBoot: {
      title: 'Gugu cannot start: the task page failed to start',
      appDirectoryInUse: 'Gugu could not move the App directory because another program is using it. Close that program, then restart Gugu.',
    },
    hostErrors: {
      agentNotOnDevice: 'This agent does not run on this device.',
      modelSessionUnknown: "The default model was updated, but the agent's current session could not be determined ({detail}). Try again later.",
      modelRuntimeUnavailable: 'The default model was updated, but the task runtime is not available, so the current session was not switched.',
      agentRuntimeNotConnected: 'The agent runtime is not connected yet.',
      engineWithoutGuguModels: "This agent's engine does not support Gugu models.",
      guguModelNotOpen: 'This Gugu model is not available to this agent ({model} / {protocol}).',
      membershipRequired: 'Gugu {model} requires a membership.',
      sessionRuntimeUnavailable: 'The task runtime is not available.',
      linkedSessionMissing: 'The linked task or session no longer exists.',
      updateFilesMissing: 'No update file information is available. Check for updates first.',
      updateOpenFailed: 'Could not open the installer: {detail}',
      updateUnsupportedArch: "This Mac's architecture ({arch}) is not supported. Installers exist only for arm64 and x64.",
      updateInstallerMissing: 'The update manifest has no installer for {arch} ({files}).',
    },
    passwordVault: {
      // macOS renders `"Gugu" is trying to <this>`, so a lowercase fragment.
      pullTitle: '"{device}" wants to use your passwords',
      pullNewDevice: 'A new device',
      pullBody: 'Open Gugu and compare the numbers on both devices.',
      verifyReason: 'show saved passwords',
    },
    tray: {
      tooltip: 'Gugu',
      show: 'Open Gugu',
      quit: 'Quit Gugu',
    },
    appMenu: {
      settings: 'Settings…',
    },
    fileViewerMenu: {
      copy: 'Copy', cite: 'Cite', comment: 'Comment', selectAll: 'Select All', quoteFile: 'Quote File',
      undo: 'Undo', redo: 'Redo', cut: 'Cut', paste: 'Paste',
    },
    fileActions: {
      finder: 'Show in Finder', explorer: 'Show in File Explorer', manager: 'Show in File Manager',
      download: 'Download', saveAs: 'Save As…', open: 'Open With', path: 'Copy Local Path',
      unavailable: 'This file is unavailable', changed: 'The file changed. Open its menu again.',
    },
    resourceActions: { 'copy-resource-url': 'Copy gugu URL', 'send-resource-url': 'Copy URL & send to…' },
    notifications: {
      closeToTray: {
        title: 'Gugu is still running in the background',
        body: 'Click the Gugu icon or reopen the app to restore it; to quit, choose Quit Gugu from the icon menu.',
      },
      authExpired: {
        title: 'Your Gugu sign-in expired',
        body: 'Gugu stopped running on this device. Sign in again to resume automatically.',
      },
    },
    windowChrome: {
      minimize: 'Minimize',
      maximize: 'Maximize',
      restore: 'Restore',
      close: 'Close',
    },
    album: {
      saved: 'Saved to your photo album',
    },
    barcodeScan: {
      hint: 'Place the QR code inside the frame',
      cancel: 'Cancel',
    },
    notificationChannels: {
      alerts: 'Messages',
      quiet: 'Silent messages',
      backgroundWatch: 'Background running',
      phoneAgent: 'Phone agent',
    },
    chatCard: {
      messagesOne: '{count} new message',
      messagesOther: '{count} new messages',
      conversationsOne: 'From {count} conversation',
      conversationsOther: 'From {count} conversations',
      authorSaid: '{author}: {body}',
      unsureOne: 'New messages in {count} conversation',
      unsureOther: 'New messages in {count} conversations',
    },
    /** 见 zh-CN 那条的说明:插件不给正文就会填一句英文默认句,所以这一行必须自己写。 */
    backgroundWatch: {
      text: 'Notifies you when someone needs your reply',
    },
    sessionHost: {
      finderFailed: 'Could not reveal the file. Check that Finder can open.',
      passwordRequest: {
        filled: 'Filled in on the card. The values are in the inputs on your tab and are not returned to you. Press the page\u2019s button (Sign in, Save) now and check the result.',
        unavailable: 'The values were not filled in: the page may have changed. Check that your tab is still on that page and request again if needed.',
        approved: 'Your fill request was approved. Sign in now: password_fill with action=start and the requestId.',
        rejected: 'Your fill request was declined. It is closed; request again if needed.',
        expired: 'Your fill request expired without an answer. It is closed; request again if needed.',
        invalidated: 'Your fill request is no longer valid. It is closed; request again if needed.',
        cancelled: 'Your fill request was cancelled. It is closed; request again if needed.',
      },
      passwordSave: {
        saved: 'Your request to save a password was accepted: it is saved. Use its credentialId from password_credentials from now on; the saved values are not returned to you.',
        rejected: 'Your request to save a password was declined. Do not ask again unless the person asks you to.',
        expired: 'Your request to save a password expired without an answer. Request again if needed.',
        invalidated: 'Your request to save a password is no longer valid. Request again if needed.',
      },
      linkMenu: { openInApp: 'Open in Gugu Browser', openInSystem: 'Open in System Browser', copyLink: 'Copy Link' },
      agentNotifications: {
        needsApproval: 'Your agent needs your approval',
        needsAnswer: 'Your agent is waiting for your answer',
      },
      integrations: {
        notCommandLine: 'This app does not connect through a command-line tool.',
        notImplemented: 'This integration is not available on this device yet. Choose another device.',
        integrityFailed: 'The downloaded tool failed verification. Install it again.',
        permissionDenied: 'Gugu cannot access the integration tool folder. Check the folder permissions, then try again.',
        diskFull: 'The disk is full. Free up space, then try again.',
        secureStorage: 'The authorization could not be saved. Check the secure storage, then try again.',
        timeout: 'The connection timed out. Check the network, then try again.',
        installFailed: 'The integration tool could not be installed. Check the network, then try again.',
        installFailedRetry: 'The integration tool could not be installed. Try again.',
        loginStartFailed: 'The authorization could not start. Check the network, then connect again.',
        verifyFailed: 'The authorization status could not be confirmed. Connect again.',
        connectionCancelled: 'This connection was cancelled.',
        noPendingAuthorization: 'No authorization is in progress. Connect again.',
        authorizationCancelled: 'The authorization was cancelled.',
        authorizationExpired: 'The authorization expired. Connect again.',
        authorizationIncomplete: 'The authorization is not complete. Connect again.',
        feishuPersonalUnconfirmed: 'Feishu could not confirm the authorization of your personal account. Connect again.',
        authorizationInvalid: 'The authorization is no longer valid. Connect again.',
      },
      sessionOptions: {
        noRuntime: 'No ACP session is running on this machine, so options cannot be changed.',
        notRunning: 'This session is not running. Its options can be changed once it runs.',
        fastUnsupported: 'The current model does not support Fast mode.',
        permissionRestart: 'Permissions unchanged. Open the session on the computer running the agent, change permissions and confirm the restart.',
        dimensionUnsupported: 'This session has no option to change: {dimension}.',
        valueUnavailable: '{value} is not one of the available options.',
        failedWithoutReason: 'The option could not be changed. The provider gave no reason.',
      },
    },
    appLinks: {
      title: 'Could not open the link',
      notInstalled: 'This link opens the App "{name}", which is not installed.',
      disabled: 'This link opens {name}, which is turned off. Turn it on in Apps, in the left rail.',
      noSuchTab: '{name} has no page this link points to. The link may come from another version.',
      noSession: 'This link opens {name} in a task that is not on this computer.',
      openFailed: 'Could not open {name}: {detail}',
    },
    phoneHost: {
      projectName: 'Phone tasks',
      agentName: 'Phone agent',
      newAgentName: 'Phone task agent',
      platformModelsOnly: 'Agents on this phone can only use Gugu models',
      disconnected: 'The phone agent host is disconnected. Reconnecting…',
      notReady: 'The phone agent host is not ready',
      notReadyRetry: 'The phone agent host is not ready. Try again shortly.',
      stopped: 'The phone agent host has stopped',
      taskCancelled: 'The task was cancelled',
      phoneTaskCancelled: 'The phone task was cancelled',
      agentNotOnThisPhone: 'This agent no longer belongs to this account or this phone, so it has stopped. Its tasks and history on this phone are kept.',
      agentGone: 'This agent is no longer on this phone',
      phoneAgentsOnly: 'This phone can only create phone agents',
      deviceMismatch: 'This phone\'s device record does not match the phone agent host',
      interrupted: 'The phone agent host was interrupted, so the result is not confirmed. Check it, then start the task again.',
      accessChanged: 'Access to phone data has changed, so earlier messages are hidden. You can send a new task.',
      recordUnreadable: 'This phone task\'s record cannot be read right now. Try again.',
      recordChanged: 'This phone task has changed. Reload it.',
      modelRetrying: 'Retrying the model request',
      summaryRetrying: 'Retrying the context summary',
      modelRecovered: 'The model request went through',
      modelNotRecovered: 'The model request still failed after retrying',
      retryAttempt: 'Attempt {attempt} of {max}, waiting {delay} ms.',
      retryEnded: 'Pi finished retry {attempt}.',
      modelProtocol: 'This Gugu model uses a protocol that phone agents do not support',
      modelNotHttps: 'The Gugu model address must use HTTPS',
      modelTicketInvalid: 'The Gugu model authorization has an invalid expiry time',
      modelRenewalInvalid: 'The renewed Gugu model authorization has an invalid expiry time',
      taskGone: 'This phone task does not exist',
      taskChanged: 'This phone task has changed. Send a new task.',
      retryInterruptedOnly: 'Only an interrupted phone task can be retried',
      taskEmpty: 'Write the task first',
      commentsInvalid: 'The comments are not valid',
      attachmentsInvalid: 'The attachments are not valid',
      sendUnconfirmed: 'The original message is still being confirmed, so its text cannot change',
      sendChanged: 'This message was already sent with other text. Retry the original message first.',
      commandUnsupported: 'Phone agents do not support this command yet',
      modelOnly: 'Phone agents only let you choose the model. Their permissions come from what you allow on the phone.',
      guguModelsOnly: 'Phone agents can only use Gugu models',
      chooseModel: 'Choose an available Gugu model',
      queueChanged: 'The queue has changed. Reload it, then reorder.',
      notQueued: 'This message is no longer in the queue',
      queuedEmpty: 'A queued message cannot be empty',
      queuedEditing: 'Finish editing this queued message first',
      callerOutdated: 'Update Gugu on the computer you are calling from',
      callerInvalid: 'Gugu on the calling side is too old, or its connection details are not valid',
      skillsMax: 'A task can have at most {count} skills',
      skillsTotal: 'The skills of a task cannot be larger than {count} bytes',
      skillsUnreadable: 'The saved skills cannot be read: {reason}',
      skillsOwnerOnly: 'Only the owner can save skills, in the skill settings on this phone',
      skillsBusy: 'The task is running, queued or waiting for confirmation. End or cancel it before changing its skills.',
      skillsConflict: 'The skills were changed elsewhere. Reload them before saving.',
      skillsSaveFailedBoth: 'The skills could not be saved, and the earlier ones could not be restored. Check the phone\'s storage, then reopen this page and check them.',
      skillsSaveFailed: 'The skills could not be saved. Check the phone\'s storage, then try again.',
      questions: {
        quotes: ['"“”', '\'‘’'],
        eventCreate: 'Create "{title}" ({when}) in the phone\'s calendar?',
        months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        day: '{month} {day}',
        dayWithYear: '{month} {day}, {year}',
        dayTime: '{day}, {time}',
        allDayOn: '{date}, all day',
        eventUpdate: 'Change this event in the phone\'s calendar? {changes}',
        changeSeparator: '; ',
        changeTitle: 'title to "{value}"',
        changeStart: 'start to {value}',
        changeEnd: 'end to {value}',
        changeLocation: 'location to "{value}"',
        changeNotes: 'new notes',
        eventDelete: 'Delete this event from the phone\'s calendar?',
        location: 'Read where the phone is now?',
        doNotDisturb: {
          off: 'Turn off Do Not Disturb on the phone?',
          priority: 'Turn on Do Not Disturb on the phone? Important people and alarms still come through.',
          alarms: 'Set the phone to alarms only?',
          silent: 'Silence the phone completely?',
        },
        validUntil: 'You can confirm until {time}',
        approve: 'Allow once',
        cancel: 'Cancel',
        onlyOnPhone: 'Only the owner can confirm this, on the task page of this phone.',
        invalidOption: 'That is not one of the answers to this phone action.',
        notThisTask: 'This phone action belongs to another account or task.',
      },
    },
    webAuthn: {
      // macOS renders `"咕咕" is trying to <this>`, so a lowercase fragment.
      touchIdReason: 'verify your identity on $1',
      chooseAccount: {
        message: 'Which account do you want to sign in to {site} with?',
        detail: 'Gugu on this Mac has more than one passkey for {site}.',
        cancel: 'Cancel',
      },
    },
    rendererCrash: {
      title: "Gugu's window keeps crashing",
      detail: 'The window crashed {count} times within a few minutes, so it is no longer reloaded automatically.',
      reload: 'Reload',
      quit: 'Quit Gugu',
    },
    updateRestart: {
      title: 'Restart to update?',
      one: '{count} running task will be interrupted.',
      other: '{count} running tasks will be interrupted.',
      unknown: 'Running tasks will be interrupted.',
      restart: 'Restart now',
      later: 'Later',
    },
    deviceActions: {
      componentsMissing: 'Gugu on this computer is missing components because the installation is incomplete. Reinstall Gugu.',
      openedSettings: '{message} System Settings is open at that page.',
      // macOS lists the app under its own name, 咕咕, in every language.
      permissions: { calendar: 'Calendars', reminders: 'Reminders', contacts: 'Contacts' },
      permissionPending: 'macOS is still waiting for an answer. Allow 咕咕 to use {permission} in the dialog on this computer, then click Connect again.',
      permissionDenied: 'macOS has not allowed Gugu to use {permission}. Turn on 咕咕 in System Settings → Privacy & Security → {permission}, then click Connect again.',
      locationOff: 'Location Services is off on this Mac. Turn it on in System Settings → Privacy & Security → Location Services, allow 咕咕, then click Connect again.',
      locationPending: 'macOS gave no answer, and may not have asked at all. If a dialog is open on this computer, click Allow, then click Connect again. Otherwise turn on 咕咕 in System Settings → Privacy & Security → Location Services, then click Connect again.',
      locationDenied: 'macOS has not allowed Gugu to use your location. Turn on 咕咕 in System Settings → Privacy & Security → Location Services, then click Connect again.',
      folders: { 'files.desktop': 'Desktop', 'files.documents': 'Documents', 'files.downloads': 'Downloads', 'files.other': 'home' },
      folderDenied: 'macOS has not allowed Gugu to open the {folder} folder. In System Settings → Privacy & Security → Files & Folders → 咕咕, turn on {folder} Folder, then click Connect again.',
      homeFolderDenied: 'macOS has not allowed Gugu to read your home folder ({path}). Turn on 咕咕 in System Settings → Privacy & Security → Full Disk Access, then click Connect again.',
      folderMissing: 'This computer has no {folder} folder ({path}).',
      folderUnreadable: 'Could not read the {folder} folder: {detail}',
      shortcutsUnreadable: 'Could not read your shortcuts: {detail}',
      testNotification: { title: 'Gugu', body: 'This computer can now show notifications from your agents.' },
      helper: {
        notFound: '{message} (Not found: {path})',
        failed: '{method} failed',
        exited: "Gugu's helper quit unexpectedly ({reason}), so this was not done.",
        notStarted: "Gugu's helper could not start: {detail}",
        timeout: '{method} did not answer within {seconds} seconds.',
        cancelled: 'Cancelled',
        quitting: 'Gugu is quitting.',
      },
    },
    egress: {
      proxyAuth: 'Your proxy requires a sign-in, which Gugu does not support. Use a proxy without one, or let Gugu bypass it in your proxy app, then try again.',
      tls: 'Gugu reached the server, but its certificate could not be verified. A proxy or security app that decrypts HTTPS often causes this. Add its root certificate to the system trust store, or turn off HTTPS decryption, then try again.',
      proxy: 'Gugu could not connect to your proxy. Check your proxy app and system proxy settings, then try again.',
      unreachable: 'Gugu could not reach the server, so this request got no answer. Check your network or proxy settings, then try again.',
      modelNoAnswer: 'The model request got no answer. See the task log for details.',
    },
    accountSwitch: { title: 'Switch account?', restart: 'Switch', later: 'Cancel' },
    terminalStillRunning: {
      title: 'Still on the same account',
      detail: 'Claude in “{name}” could not be stopped. End it in its terminal, then try again.',
      failed: "Claude in this account's terminals could not be stopped. Try again; if that does not help, restart Gugu.",
    },
    sessionPlatform: {
      credentialUnavailable: {
        signedOut: 'Gugu: you are signed out. Sign in again in Gugu, then resend',
        modelUnavailable: 'Gugu: this model is currently unavailable. Switch to another model, then resend',
        membership: 'Gugu: the Gugu model you are using needs a membership. Switch models, or get a membership, then resend',
        unreachable: 'Gugu: cannot reach the Gugu service. Resend later',
        serviceUnavailable: 'Gugu: the Gugu service returned an error. Resend later',
      },
    },
  },
} as const

export type HostCatalog = (typeof HOST_CATALOG)[SupportedLocale]

export function isResolvedLocale(value: unknown): value is SupportedLocale {
  return SUPPORTED_LOCALES.includes(value as SupportedLocale)
}

export function hostCatalog(locale: SupportedLocale): HostCatalog {
  return HOST_CATALOG[locale]
}

/** Fill `{name}` placeholders of a host catalog sentence. A placeholder without a value is a wiring error. */
export function hostText(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`host text is missing {${name}}`)
    return value
  })
}

/** What stopping running tasks asks first: to restart into an update, or to switch accounts. `count` null: not known. */
export function interruptCopy(catalog: HostCatalog, why: 'updateRestart' | 'accountSwitch', count: number | null) {
  const { title, restart, later } = catalog[why], { unknown, one, other } = catalog.updateRestart
  return { title, restart, later, detail: count === null ? unknown : (count === 1 ? one : other).replace('{count}', String(count)) }
}
