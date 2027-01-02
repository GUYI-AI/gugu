export default {
  "staleRead": {
    "failed": "无法获取最新内容，当前显示上次读取的结果。",
    "retry": "重试",
    "refreshing": "正在刷新",
    "notLatest": "不是最新内容",
    "pullFailed": "刷新失败"
  },
  "menu": {
    "search": "搜索",
    "noResults": "无结果"
  },
  "agentName": {
    "naming": "正在生成名称…"
  },
  "actions": {
    "copy": "复制",
    "copyFailed": "复制失败"
  },
  "cloudComputer": {
    "reason": {
      "plan_required": "你的咕咕需要 Plus 及以上套餐。",
      "membership_expired": "会员已到期，云端资源已停用。请续费，或将其迁移到你自己的电脑。",
      "timeout": "两分钟内未能建立连接。",
      "network": "无法连接咕咕服务，请检查网络后重试。",
      "signed_out": "登录已失效，请重新登录后重试。",
      "gone": "你的咕咕已关闭。",
      "failed": "你的咕咕运行出错。",
      "server_install_failed": "云端服务安装失败，请重试。",
      "server_start_failed": "云端服务启动失败，请重试。",
      "account_offline": "云端账号无法上线，请重试。",
      "package_update_pending": "更新将在当前任务结束后进行，请稍后重试。",
      "home_restore_failed": "无法恢复之前的数据，请稍后重试。",
      "host_unconfirmed": "暂时无法确认云主机状态，请稍后重试。",
      "assistant_create_failed": "助理创建失败，请重试。",
      "assistant_busy": "助理正忙，请稍后重试。",
      "login_expired": "云端登录已失效，需要重新授权。",
      "device_removed": "云端设备已被移除，需要确认后恢复。",
      "provision_incomplete": "开通未完成，请重试。",
      "wake_incomplete": "准备未完成，请稍后重试。",
      "sleep_incomplete": "操作未完成，请稍后重试。",
      "close_incomplete": "关闭未完成，请重试。",
      "computer_lost": "云服务商已回收你的咕咕，原有数据无法恢复。",
      "expired": "云电脑已到期，续费后继续使用。",
      "refund_due": "云电脑没有开成，钱已退或正在退给你。",
      "refund_pending": "这一期正在退款，不能再开。",
      "account_banned": "账号已停用，云电脑不能使用。",
      "account_unsupported": "这个账号不能使用云电脑。"
    }
  },
  "machineNotice": {
    "singleOffline": "{{device}}离线。",
    "pageOffline": "{{names}}离线",
    "pageOfflineMany": "{{names}}离线",
    "pageOfflineHint": "这台电脑开机联网后再试",
    "pageOfflineHintMany": "这些电脑开机联网后再试",
    "singleUnreachable": "暂时连不上{{device}}。",
    "phoneDown": "手机没连上网。",
    "manyOffline": "{{count}} 台机器离线：{{names}}。",
    "manyUnreachable": "{{count}} 台机器暂时连不上：{{names}}。",
    "moreNames": "{{names}} 等",
    "cached": "显示的是上次的内容。",
    "partlyCached": "有缓存的显示上次内容，其余暂时看不到。",
    "unavailable": "这些机器上的{{content}}暂时看不到。",
    "unavailableOne": "它上面的{{content}}暂时看不到。",
    "retry": "重试",
    "retryAll": "全部重试",
    "dismiss": "关闭机器连接提示",
    "retryFailed": "仍然连不上，请稍后重试。",
    "content": {
      "sessions": "会话",
      "settings": "设置",
      "automations": "定时任务",
      "actions": "设备操作",
      "apps": "应用",
      "folders": "文件夹"
    }
  },
  "connection": {
    "checkDevice": "请在「{{device}}」打开{{brand}}并检查网络。",
    "signInOnDevice": "请到「{{device}}」用原邮箱重新登录{{brand}}，原智能体随后可继续。",
    "signInSsh": "「{{device}}」需要重新验证 SSH 身份。在顶部「需要登录」里登录后，原智能体可继续。",
    "online": "在线",
    "connecting": "连接中",
    "unreachable": "暂时连不上",
    "deviceOffline": "设备离线",
    "computerOffline": "电脑离线",
    "lastSeen": "最后在线 {{time}}",
    "retry": "重新连接"
  },
  "agentStatus": {
    "running": "运行中",
    "parked": "后台运行中",
    "needsApproval": "待批准",
    "needsAnswer": "待回答",
    "needsPlanReview": "待审阅计划",
    "needsAction": "需要你处理",
    "error": "出错了",
    "done": "已完成",
    "idle": "空闲",
    "online": "在线",
    "offline": "离线",
    "archived": "已归档",
    "removed": "已移除",
    "pending": "确认中",
    "starting": "启动中",
    "resuming": "恢复中",
    "none": "状态不可用"
  },
  "agentShare": {
    "copied": "已复制",
  },
  "dialog": {
    "close": "关闭对话框",
    "label": "对话框"
  },
  "errors": {
    "offline": "网络连接失败，请检查网络后重试",
    "renameFailed": "重命名失败，请稍后重试。",
    "transferNotConfigured": "服务器尚未配置文件传输，请联系管理员完成配置。",
    "transferFull": {
      "download": {
        "account": "本账号本月的文件下载额度已用完。",
        "group": "这个群本月的文件下载额度已用完。",
        "global": "本月文件下载已达到服务上限。"
      },
      "storage": {
        "account": "本账号的文件存储额度已用完，文件无法上传。",
        "group": "这个群的文件存储已满，文件无法上传。",
        "global": "文件存储已达到服务上限，文件无法上传。"
      }
    }
  },
  "link": {
    "down": "未连接",
    "phoneDown": "手机没连上网",
    "waiting": "等待网络…",
    "waitingHint": "连上后自动读取"
  },
  "relativeTime": {
    "daysAgo": "{{count}} 天前",
    "daysAgo_one": "{{count}} 天前",
    "daysAgo_other": "{{count}} 天前",
    "hoursAgo": "{{count}} 小时前",
    "hoursAgo_one": "{{count}} 小时前",
    "hoursAgo_other": "{{count}} 小时前",
    "justNow": "刚刚",
    "minutesAgo": "{{count}} 分钟前",
    "minutesAgo_one": "{{count}} 分钟前",
    "minutesAgo_other": "{{count}} 分钟前"
  },
  "notice": {
    "previous": "上一条提示",
    "next": "下一条提示",
    "position": "第 {{index}} 条，共 {{total}} 条提示",
    "later": "以后再说",
    "close": "关闭"
  },
  "toast": {
    "dismiss": "关闭提示",
    "rateRefused": "操作太频繁，请稍后再试。",
    "rateLimited": "操作太频繁，请 {{seconds}} 秒后再试。"
  },
  "tabs": {
    "pending": "{{label}}，{{count}} 条待处理",
    "pending_one": "{{label}}，{{count}} 条待处理",
    "pending_other": "{{label}}，{{count}} 条待处理"
  }
} as const;
