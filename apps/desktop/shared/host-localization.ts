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
    /**
     * @@@touchid-passkey 内置浏览器的 Touch ID 通行密钥(electron/macWebAuthn.ts)。touchIdReason 由 macOS 拼进系统指纹框:
     * 「"咕咕"正在尝试<这一句>」,`$1` 换成网站域名。chooseAccount = 同一网站存着多把时让人选。
     */
    // Why a device_call did not go through. The agent reads it, and may pass it on.
    deviceActionCaller: {
      timeUnknown: '时间未知',
      justNow: '不到 1 分钟前',
      minutesAgo: '{count} 分钟前',
      hoursAgo: '{count} 小时前',
      daysAgo: '{count} 天前',
      serverHasNone: '「{device}」是咕咕 server，不提供设备动作；要用屏幕、剪贴板、通知这些，请调用户自己的电脑或手机',
      otherDevice: '设备能力只能由这台设备上的任务 Agent 使用。请在这台设备上创建任务 Agent：session_spawn device="device:{id}"。若任务宿主未启用，请主人先到那台设备开启任务宿主；不能由其他设备代调。',
      offline: '「{device}」现在离线（最后在线：{seen}），这次没有发出去；那台设备上的咕咕开着、联网后再试',
      listUnreadable: '「{device}」读取动作清单失败，这次没有发出去：{detail}',
      notSupported: '「{device}」上的咕咕还不支持被调用动作（版本太旧或还没接入），更新那台设备上的咕咕后再试',
      actionUnknown: '「{device}」没有登记动作 {action}；它能做的：{actions}',
      noActions: '无',
      callUnknown: '「{device}」上的咕咕不认识这个调用，更新那台设备上的咕咕后再试',
      deviceError: '「{device}」回了错误：{detail}',
      replyUnreadable: '「{device}」的应答看不懂',
      noSuchDevice: '你的账号下没有设备 {id}（不带 device 调 device_actions 列出你的设备）',
      noSuchAction: '{device} 上没有动作 {action}（带 device 不带 group / name 调 device_actions 看它有哪些）',
      noSuchGroup: '{device} 上没有分组 {group}（带 device 不带 group / name 调 device_actions 看它有哪些）',
      noAnswer: '「{device}」没有回应（{seconds} 秒内两次都没回「收到」），这次可能没有执行；可能是那台设备上的咕咕刚关掉或断网了（{detail}）',
      cancelled: '调用方取消了这次调用（设备上可能已经开始执行）',
      timedOut: '「{device}」{seconds} 秒内没交结果',
      lost: '「{device}」执行中失联（{seconds} 秒没报进度），不知道做完没有',
    },
    // What a device action asks the person before it goes ahead. An agent relays the sentence as it is.
    deviceQuestions: {
      separator: '、',
      inParens: '（{text}）',
      noSubject: '（无主题）',
      untitled: '（无标题）',
      dayTime: '{day} {time}',
      allDay: '{day} 全天',
      calendarExists: '已经有叫「{name}」的日历{where}，还要再建一个同名的吗？',
      calendarDelete: '要删除日历「{name}」{where}和里面的全部日程吗？删了不能撤销。{isDefault}',
      calendarIsDefault: '它是新日程默认放进去的日历。',
      eventClash: '这段时间已经有{events}{more}，还要建「{title}」吗？',
      eventItem: '「{title}」（{when}）',
      eventClashMore: ' 等 {count} 个日程',
      eventDelete: '要删除日程「{title}」（{when}）吗？{others}',
      eventDeleteThis: '要删除重复日程「{title}」{at} 的这一次吗？{others}',
      eventDeleteFuture: '要删除重复日程「{title}」从 {at} 起的这一次及以后各次吗？{others}',
      eventOthers: '它有 {count} 位参与者，删除可能会通知到他们。',
      listExists: '已经有叫「{name}」的提醒列表{where}，还要再建一个同名的吗？',
      listDelete: '要删除提醒列表「{name}」{where}和里面的全部提醒吗？删了不能撤销。{isDefault}',
      listDeleteCounted: '要删除提醒列表「{name}」{where}和里面的全部 {count} 条提醒吗？删了不能撤销。{isDefault}',
      listIsDefault: '它是新提醒默认放进去的列表。',
      reminderExists: '「{list}」里已经有没完成的提醒「{title}」{due}，还要再建一条吗？',
      reminderExistsDue: '（到期 {when}）',
      reminderDelete: '要删除提醒「{title}」（「{list}」列表{due}）吗？',
      reminderDeleteDue: '，到期 {when}',
      mailTrash: '要把这 {count} 封邮件移到废纸篓吗？{subjects}',
      mailTrashSubject: '「{subject}」',
      mailTrashMore: ' 等 {count} 封',
      mailSend: '要用{sender}给 {to} 发主题为「{subject}」的邮件吗？{extra}',
      mailSender: '「{address}」',
      mailDefaultSender: '默认账户',
      mailExtraSeparator: ',',
      mailCc: '抄送 {list}',
      mailBcc: '密送 {list}',
      mailAttachments: '附件 {list}',
      mailReply: '要给邮件「{subject}」的发件人发一封回复吗？{content}',
      mailReplyDraft: '要给邮件「{subject}」的发件人写一封回复存成草稿吗？{content}',
      mailReplyAll: '要给邮件「{subject}」的发件人和所有收件人发一封回复吗？{content}',
      mailReplyAllDraft: '要给邮件「{subject}」的发件人和所有收件人写一封回复存成草稿吗？{content}',
      mailReplyContent: '回复内容「{text}」',
      mailReplyEmpty: '（不加正文）',
      mailForward: '要把邮件「{subject}」转发给 {to} 吗？{note}',
      mailForwardDraft: '要把邮件「{subject}」转发给 {to} 吗？（先存成草稿）{note}',
      withNote: '附言「{text}」',
      imessageSend: '要给 {to} 发 iMessage{content}吗？',
      imessageText: '「{text}」',
      imessageFiles: '附上文件 {files}',
      imessageTextAndFiles: '「{text}」并附上文件 {files}',
      imessageSendFiles: '要通过 iMessage 给 {to} 发送文件 {files} 吗？{note}',
      noteExists: '备忘录文件夹「{folder}」里已经有一条叫「{name}」的备忘录了，还要再建一条同名的吗？',
      noteDelete: '要删除备忘录「{name}」吗？（会先放进「最近删除」）',
      shortcutRun: '要在这台电脑上运行快捷指令「{name}」吗？',
      fileMoveOver: '「{to}」已经有了{existing}，要用移过来的「{from}」替换它吗？被替换的那个会移到废纸篓。',
      fileCopyOver: '「{to}」已经有了{existing}，要用复制过来的「{from}」替换它吗？被替换的那个会移到废纸篓。',
      fileIsFolder: '是个文件夹',
      fileOverwrite: '要覆盖「{path}」吗？现有 {size}（{modified} 改过），会换成新的 {newSize}。',
      trashOne: '要把「{path}」移到废纸篓吗？',
      trashMany: '要把这 {count} 项移到废纸篓吗？\n{list}',
      trashMore: '\n…等共 {count} 项',
      tagRename: '要把 {count} 个文件上的标签「{from}」改成「{to}」吗？',
      tagRemove: '要去掉 {count} 个文件上的标签「{from}」吗？',
      attributeSet: '要改写「{path}」的 {name}（{what}）吗？',
      attributeRemove: '要删掉「{path}」的 {name}（{what}）吗？',
      attributeQuarantine: 'macOS 打开这个下载来的文件前做的安全检查',
      attributeProvenance: 'macOS 记的这个文件的来源',
      attributeAccess: '系统记的哪些 App 可以打开它',
      attributeSystemProtection: '系统完整性保护',
      attributeCodeSignature: '代码签名相关的信息',
      scriptRun: '要在这台电脑上运行这段 {language} 脚本吗？{where}\n{script}',
      scriptWhere: '（在 {folder} 里）',
      // Filled in by the Mac helper, which reads the contact (Contacts.swift).
      contacts: {
        separator: '、',
        exists: '通讯录里已经有 {count} 位「{name}」：{list}。还要再新建一个同名联系人吗？',
        update: '修改{who}会删掉：{lost}。确定吗？',
        updateMore: ' 等 {count} 项',
        delete: '要从这台电脑的通讯录里删除{who}吗？删除后无法撤销。',
        who: '「{name}」',
        whoDetailed: '「{name}」（{about}）',
        detailSeparator: '，',
        lostText: '{field}「{value}」',
        lostItem: '{field} {value}',
        firstName: '名',
        lastName: '姓',
        middleName: '中间名',
        nickname: '昵称',
        organization: '公司',
        jobTitle: '职位',
        department: '部门',
        note: '备注',
        email: '邮箱',
        phone: '电话',
        address: '地址',
        url: '网址',
        birthday: '生日',
      },
    },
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
    /** 经 SSH 装咕咕 server 时「查看详情」里的步骤行和失败原话(electron/server/ssh-install)。 */
    sshInstall: {
      logConnect: '── 连接 {machine} ──',
      logDownload: '── 在 {machine} 上下载 ──',
      logDesktopDownload: '── 该设备无法连接下载站,改由本机下载后传输 ──',
      logService: '── 注册常驻服务 ──',
      logLogin: '── 登录 ──',
      needsFetcher: '安装失败:需要 curl 或 wget 其中之一',
      noTempFile: '安装失败:建不了临时文件',
      scriptDownloadFailed: '安装失败:下载安装脚本失败({url})',
      versionMissing: '下载站上没有 {version} 这一版:{url}',
      badManifest: '版本清单格式不对:{manifest}',
      notAScript: '安装脚本内容不对',
      emptyDownload: '下载站没有返回内容',
      checksumMismatch: '包校验不通过(期望 {expected},实际 {actual})',
      badVersion: '版本号格式不对',
      badChecksum: '校验值格式不对',
      badScript: '安装脚本里含有分隔行',
      badCredential: '登录凭证格式不对',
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
    deviceActionCaller: {
      timeUnknown: 'unknown',
      justNow: 'less than a minute ago',
      minutesAgo: '{count} min ago',
      hoursAgo: '{count} h ago',
      daysAgo: '{count} days ago',
      serverHasNone: '"{device}" is a Gugu server, which has no device actions. For the screen, clipboard or notifications, call the person\'s own computer or phone.',
      otherDevice: 'Only a task agent on that device can use its device actions. Create one there: session_spawn device="device:{id}". If the device does not host tasks yet, ask its owner to turn that on there first. No other device can make this call for it.',
      offline: '"{device}" is offline (last seen: {seen}), so nothing was sent. Try again when Gugu is open there and connected.',
      listUnreadable: '"{device}" could not read its list of actions, so nothing was sent: {detail}',
      notSupported: 'Gugu on "{device}" does not take device actions yet (an old version, or not set up). Update Gugu there and try again.',
      actionUnknown: '"{device}" has no action {action}. It has: {actions}',
      noActions: 'none',
      callUnknown: 'Gugu on "{device}" does not know this call. Update Gugu there and try again.',
      deviceError: '"{device}" returned an error: {detail}',
      replyUnreadable: 'The reply from "{device}" could not be read.',
      noSuchDevice: 'Your account has no device {id}. Call device_actions without device to list your devices.',
      noSuchAction: '{device} has no action {action}. Call device_actions with the device, without group or name, to see what it has.',
      noSuchGroup: '{device} has no group {group}. Call device_actions with the device, without group or name, to see what it has.',
      noAnswer: '"{device}" did not answer (two tries in {seconds} seconds), so this may not have run. Gugu there may have just closed or lost its connection ({detail}).',
      cancelled: 'The caller cancelled this call. The device may have already started it.',
      timedOut: '"{device}" gave no result within {seconds} seconds.',
      lost: '"{device}" went silent while running this (no progress for {seconds} seconds). It is not known whether it finished.',
    },
    deviceQuestions: {
      separator: ', ',
      inParens: ' ({text})',
      noSubject: '(no subject)',
      untitled: '(untitled)',
      dayTime: '{day}, {time}',
      allDay: '{day}, all day',
      calendarExists: 'There is already a calendar named "{name}"{where}. Create another one with the same name?',
      calendarDelete: 'Delete the calendar "{name}"{where} and all the events in it? This cannot be undone.{isDefault}',
      calendarIsDefault: ' New events go to this calendar by default.',
      eventClash: 'That time already has {events}{more}. Create "{title}" anyway?',
      eventItem: '"{title}" ({when})',
      eventClashMore: ' and more ({count} events in all)',
      eventDelete: 'Delete the event "{title}" ({when})?{others}',
      eventDeleteThis: 'Delete only the {at} occurrence of the repeating event "{title}"?{others}',
      eventDeleteFuture: 'Delete the {at} occurrence of the repeating event "{title}" and all later ones?{others}',
      eventOthers: ' Its attendees ({count}) may be notified.',
      listExists: 'There is already a reminder list named "{name}"{where}. Create another one with the same name?',
      listDelete: 'Delete the reminder list "{name}"{where} and everything in it? This cannot be undone.{isDefault}',
      listDeleteCounted: 'Delete the reminder list "{name}"{where} and everything in it (reminders: {count})? This cannot be undone.{isDefault}',
      listIsDefault: ' New reminders go to this list by default.',
      reminderExists: '"{list}" already has an unfinished reminder "{title}"{due}. Create another one?',
      reminderExistsDue: ' (due {when})',
      reminderDelete: 'Delete the reminder "{title}" (in "{list}"{due})?',
      reminderDeleteDue: ', due {when}',
      mailTrash: 'Move these emails ({count}) to the Trash?{subjects}',
      mailTrashSubject: ' "{subject}"',
      mailTrashMore: ' and more ({count} in all)',
      mailSend: 'Send an email to {to} from {sender} with the subject "{subject}"?{extra}',
      mailSender: '{address}',
      mailDefaultSender: 'the default account',
      mailExtraSeparator: '; ',
      mailCc: 'Cc: {list}',
      mailBcc: 'Bcc: {list}',
      mailAttachments: 'attachments: {list}',
      mailReply: 'Reply to the sender of "{subject}"?{content}',
      mailReplyDraft: 'Save a draft reply to the sender of "{subject}"?{content}',
      mailReplyAll: 'Reply to the sender and all recipients of "{subject}"?{content}',
      mailReplyAllDraft: 'Save a draft reply to the sender and all recipients of "{subject}"?{content}',
      mailReplyContent: ' Your reply: "{text}"',
      mailReplyEmpty: ' (no text)',
      mailForward: 'Forward the email "{subject}" to {to}?{note}',
      mailForwardDraft: 'Save a draft that forwards the email "{subject}" to {to}?{note}',
      withNote: ' With the message: "{text}"',
      imessageSend: 'Send an iMessage to {to}{content}?',
      imessageText: ': "{text}"',
      imessageFiles: ' with these files: {files}',
      imessageTextAndFiles: ': "{text}", with these files: {files}',
      imessageSendFiles: 'Send these files to {to} by iMessage: {files}?{note}',
      noteExists: 'The Notes folder "{folder}" already has a note named "{name}". Create another one with the same name?',
      noteDelete: 'Delete the note "{name}"? (It goes to Recently Deleted first.)',
      shortcutRun: 'Run the shortcut "{name}" on this computer?',
      fileMoveOver: '"{to}" already exists{existing}. Replace it by moving "{from}" here? The replaced one goes to the Trash.',
      fileCopyOver: '"{to}" already exists{existing}. Replace it with a copy of "{from}"? The replaced one goes to the Trash.',
      fileIsFolder: 'a folder',
      fileOverwrite: 'Overwrite "{path}"? It is {size} now (modified {modified}) and will be replaced with {newSize} of new content.',
      trashOne: 'Move "{path}" to the Trash?',
      trashMany: 'Move these {count} items to the Trash?\n{list}',
      trashMore: '\n… {count} items in all',
      tagRename: 'Rename the tag "{from}" to "{to}" on every file that has it ({count})?',
      tagRemove: 'Remove the tag "{from}" from every file that has it ({count})?',
      attributeSet: 'Change {name} ({what}) on "{path}"?',
      attributeRemove: 'Remove {name} ({what}) from "{path}"?',
      attributeQuarantine: 'the security check macOS makes before opening this downloaded file',
      attributeProvenance: 'where macOS recorded this file came from',
      attributeAccess: 'which apps the system lets open it',
      attributeSystemProtection: 'System Integrity Protection',
      attributeCodeSignature: 'code signing information',
      scriptRun: 'Run this {language} script on this computer?{where}\n{script}',
      scriptWhere: ' (in {folder})',
      contacts: {
        separator: ', ',
        exists: 'Contacts already has "{name}" ({count}): {list}. Create another contact with the same name?',
        update: 'Changing {who} removes: {lost}. Go ahead?',
        updateMore: ' and more ({count} in all)',
        delete: 'Delete {who} from Contacts on this computer? This cannot be undone.',
        who: '"{name}"',
        whoDetailed: '"{name}" ({about})',
        detailSeparator: ', ',
        lostText: '{field} "{value}"',
        lostItem: '{field} {value}',
        firstName: 'first name',
        lastName: 'last name',
        middleName: 'middle name',
        nickname: 'nickname',
        organization: 'company',
        jobTitle: 'job title',
        department: 'department',
        note: 'note',
        email: 'email',
        phone: 'phone',
        address: 'address',
        url: 'URL',
        birthday: 'birthday',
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
    sshInstall: {
      logConnect: '── Connecting to {machine} ──',
      logDownload: '── Downloading on {machine} ──',
      logDesktopDownload: '── The device cannot reach the download site. Downloading here and sending it over ──',
      logService: '── Registering the background service ──',
      logLogin: '── Signing in ──',
      needsFetcher: 'Installation failed: curl or wget is needed',
      noTempFile: 'Installation failed: could not create a temporary file',
      scriptDownloadFailed: 'Installation failed: could not download the install script ({url})',
      versionMissing: 'The download site has no version {version}: {url}',
      badManifest: 'Could not read the version information: {manifest}',
      notAScript: 'The install script on the download site is not a script',
      emptyDownload: 'The download site returned nothing',
      checksumMismatch: 'The package does not match its checksum (expected {expected}, got {actual})',
      badVersion: 'The version number is not valid',
      badChecksum: 'The checksum is not valid',
      badScript: 'The install script contains a reserved line',
      badCredential: 'The sign-in credentials are not valid',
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
