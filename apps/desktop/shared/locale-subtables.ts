// Two sub-tables of the renderer's message tables that the main process reads too: one copy, read by both processes.
// - Device-action group names: the settings tables show them as devices.deviceActions.group; the main process quotes
//   them when it refuses a call (electron/device-actions/runtime.ts).
// - Why a widget is unavailable: the messaging tables show it as message.widgetUnavailable; the main process adds it to
//   an extension check report (extension-check.ts).
// The locale tables (src/i18n/locales/<locale>/settings.ts, messaging.ts) take these objects as they are.

export const enUSDeviceActionGroups = {
  "sms": "SMS",
  "recordings": "Recordings",
  "photos": "Photos",
  "calendar": "Calendar",
  "reminders": "Reminders",
  "contacts": "Contacts",
  "notes": "Notes",
  "mail": "Mail",
  "messages": "Messages",
  "files_desktop": "Desktop",
  "files_documents": "Documents",
  "files_downloads": "Downloads",
  "files_other": "Other files",
  "files": "Files",
  "screen": "Screen",
  "clipboard": "Clipboard",
  "location": "Location",
  "device": "Device",
  "system": "System",
  "shell": "Terminal & automation",
  "notification": "Notifications",
  "url": "Open links",
  "shortcuts": "Shortcuts",
  "notifications": "Notifications",
  "alarm": "Alarms",
  "dnd": "Do Not Disturb",
  "timer": "Timer",
  "health": "Health",
  "perf": "Performance readings"
} as const

export const zhCNDeviceActionGroups = {
  "sms": "短信",
  "recordings": "录音",
  "photos": "相册",
  "calendar": "日历",
  "reminders": "提醒事项",
  "contacts": "通讯录",
  "notes": "备忘录",
  "mail": "邮件",
  "messages": "信息",
  "files_desktop": "桌面",
  "files_documents": "文稿",
  "files_downloads": "下载",
  "files_other": "其他文件",
  "files": "文件",
  "screen": "屏幕",
  "clipboard": "剪贴板",
  "location": "位置",
  "device": "设备",
  "system": "系统",
  "shell": "终端与自动化",
  "notification": "通知",
  "url": "打开链接",
  "shortcuts": "快捷指令",
  "notifications": "通知",
  "alarm": "闹钟",
  "dnd": "勿扰",
  "timer": "计时器",
  "health": "健康",
  "perf": "性能读数"
} as const

export const enUSWidgetUnavailable = { "missing": "App is not installed.", "disabled": "App is switched off.", "view": "This App view is unavailable.", "platform": "This App cannot run here." } as const

export const zhCNWidgetUnavailable = { "missing": "尚未安装应用。", "disabled": "应用已关闭。", "view": "此应用视图不可用。", "platform": "这台设备无法运行此应用。" } as const
