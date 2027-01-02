import type { CapacitorConfig } from '@capacitor/cli'

export function mobileAppIdentity(tier = process.env.GUGU_TIER || 'production') {
  if (tier === 'global') return { appId: 'app.gugu.chat.global', appName: 'Gugu' }
  if (!['production', 'beta'].includes(tier)) throw new Error('Unknown mobile app tier')
  return tier === 'beta' ? { appId: 'app.gugu.chat.beta', appName: '咕咕 Beta' } : { appId: 'app.gugu.chat', appName: '咕咕' }
}

const config: CapacitorConfig = {
  ...mobileAppIdentity(),
  webDir: 'dist-phone',
  // Native bridge calls include opaque login bytes; debug logging must not print their arguments.
  loggingBehavior: 'none',
  ios: {
    path: 'apps/mobile/ios',
    // iOS uses one local foreground notification outlet plus native visible APNs.
    includePlugins: ['@capacitor/app', '@capacitor/clipboard', '@capacitor/device', '@capacitor/local-notifications', 'capacitor-native-settings'],
  },
  android: {
    path: 'apps/mobile/android',
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
  plugins: {
    App: { disableBackButtonHandler: true },
    // 状态栏小图标 = 单色字形(scripts/build/gen-tray-icons.py 与托盘图标同源生成);不配会退回安卓自带的「i」。着色用 App 自己的 colorAccent,与「后台守着」那条常驻通知同色。
    LocalNotifications: { smallIcon: 'ic_stat_gugu', iconColor: '#07C160' },
  },
}

export default config
