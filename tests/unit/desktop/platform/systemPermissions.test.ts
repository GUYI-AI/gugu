// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// product spec (#5693) — the Android adapter must report the system's own permission
// state, route each row to "ask" or "open system settings", and post notifications without ever
// bouncing the user into the exact-alarm settings screen. Native plugins are mocked; the adapter
// logic runs in jsdom.

const watching = (computers: number) => ({ computers, messages: false, phone: false, action: null })

const mocks = vi.hoisted(() => ({
  appState: vi.fn(),
  waitOwner: vi.fn(),
  waits: vi.fn(),
  notificationsCheck: vi.fn(),
  notificationsRequest: vi.fn(),
  createChannel: vi.fn(),
  ensureQuietChannel: vi.fn(),
  readNotificationStatus: vi.fn(),
  openNotificationChannel: vi.fn(),
  tidyChannels: vi.fn(),
  schedule: vi.fn(),
  cameraCheck: vi.fn(),
  cameraRequest: vi.fn(),
  microphoneCheck: vi.fn(),
  microphoneRequest: vi.fn(),
  openSettings: vi.fn(),
  openIOSSettings: vi.fn(),
  batteryCheck: vi.fn(),
  batteryRequest: vi.fn(),
  bgEnable: vi.fn(),
  describeOngoing: vi.fn(),
  bgDisable: vi.fn(),
}))

vi.mock('@capacitor/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, getPlatform: () => 'android', isPluginAvailable: (name: string) => name === 'GuguChatNotifications' || actual.Capacitor.isPluginAvailable(name) },
    registerPlugin: (name: string) => name === 'GuguChatNotifications' ? { waitOwner: mocks.waitOwner, waits: mocks.waits } : name === 'GuguNotificationChannels' ? {
      ensureQuietChannel: mocks.ensureQuietChannel,
      readStatus: mocks.readNotificationStatus,
      openSettings: mocks.openNotificationChannel,
      tidy: mocks.tidyChannels,
    } : name === 'GuguOngoingNotification' ? { describe: mocks.describeOngoing } : actual.registerPlugin(name),
  }
})

// One permission plugin holds both: each test answers through the device it asks about.
vi.mock('../../../../apps/desktop/src/platform/capacitorMediaPermissions', () => ({ nativeMediaPermissions: {
  checkPermissions: async () => ({ ...await mocks.microphoneCheck(), ...await mocks.cameraCheck() }),
  requestPermissions: (options: { permissions: ['microphone' | 'camera'] }) =>
    options.permissions[0] === 'camera' ? mocks.cameraRequest(options) : mocks.microphoneRequest(options),
} }))

vi.mock('@anuradev/capacitor-background-mode', () => ({
  BackgroundMode: {
    checkBatteryOptimizations: mocks.batteryCheck,
    requestDisableBatteryOptimizations: mocks.batteryRequest,
    enable: mocks.bgEnable,
    disable: mocks.bgDisable,
  },
}))

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: mocks.notificationsCheck,
    requestPermissions: mocks.notificationsRequest,
    createChannel: mocks.createChannel,
    schedule: mocks.schedule,
  },
}))
vi.mock('capacitor-native-settings', () => ({
  AndroidSettings: {
    AppNotification: 'app_notification',
    ApplicationDetails: 'application_details',
    BatteryOptimization: 'battery_optimization',
  },
  IOSSettings: { App: 'App' },
  NativeSettings: { open: mocks.openSettings, openIOS: mocks.openIOSSettings },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(), getState: mocks.appState } }))

type CapacitorModule = typeof import('../../../../apps/desktop/src/platform/capacitor')
let capacitorPlatform: CapacitorModule['capacitorPlatform']
let toSystemPermissionState: CapacitorModule['toSystemPermissionState']
let setAndroidPushConfirmed: typeof import('../../../../apps/desktop/src/mobile/android-push/androidPushState')['setAndroidPushConfirmed']
import { desktopSystemPermissions, electronPlatform } from '../../../../apps/desktop/src/platform/electron'
import { webPlatform } from '../../../../apps/desktop/src/platform/web'
import { systemPermissionAction } from '../../../../apps/desktop/src/lib/systemPermissions'

beforeEach(async () => {
  vi.resetModules()
  for (const mock of Object.values(mocks)) mock.mockReset()
  const { applyLocalePreference } = await import('../../../../apps/desktop/src/i18n/runtime')
  applyLocalePreference('zh-CN', false)
  ;({ setAndroidPushConfirmed } = await import('../../../../apps/desktop/src/mobile/android-push/androidPushState'))
  ;({ capacitorPlatform, toSystemPermissionState } = await import('../../../../apps/desktop/src/platform/capacitor'))
  setAndroidPushConfirmed(false)
  mocks.appState.mockResolvedValue({ isActive: false })
  mocks.createChannel.mockResolvedValue(undefined)
  mocks.ensureQuietChannel.mockResolvedValue({ id: 'gugu-alerts-quiet-v2' })
  mocks.schedule.mockResolvedValue({ notifications: [] })
})

describe('system permission state mapping', () => {
  it('treats only the plugin\'s "denied" as blocked — the state where the system will not show a dialog again', () => {
    expect(toSystemPermissionState('granted')).toBe('granted')
    expect(toSystemPermissionState('limited')).toBe('granted')
    expect(toSystemPermissionState('prompt')).toBe('prompt')
    expect(toSystemPermissionState('prompt-with-rationale')).toBe('prompt')
    expect(toSystemPermissionState('denied')).toBe('blocked')
  })

  it('never leaves a row without an action: ask while the system still asks, otherwise open system settings', () => {
    expect(systemPermissionAction('prompt')).toBe('request')
    expect(systemPermissionAction('blocked')).toBe('open-settings')
    expect(systemPermissionAction('granted')).toBe('open-settings')
  })

  it('reads each permission from its own plugin', async () => {
    mocks.notificationsCheck.mockResolvedValue({ display: 'prompt-with-rationale' })
    mocks.cameraCheck.mockResolvedValue({ camera: 'denied' })
    await expect(capacitorPlatform.checkSystemPermission('notifications')).resolves.toBe('prompt')
    await expect(capacitorPlatform.checkSystemPermission('camera')).resolves.toBe('blocked')
    mocks.microphoneCheck.mockResolvedValue({ microphone: 'granted' })
    await expect(capacitorPlatform.checkSystemPermission('microphone')).resolves.toBe('granted')
    expect(mocks.microphoneRequest).not.toHaveBeenCalled()
  })

  it('returns the state after the system dialog', async () => {
    mocks.notificationsRequest.mockResolvedValue({ display: 'granted' })
    mocks.cameraRequest.mockResolvedValue({ camera: 'prompt-with-rationale' })
    await expect(capacitorPlatform.requestSystemPermission('notifications')).resolves.toBe('granted')
    await expect(capacitorPlatform.requestSystemPermission('camera')).resolves.toBe('prompt')
    mocks.microphoneRequest.mockResolvedValue({ microphone: 'denied' })
    await expect(capacitorPlatform.requestSystemPermission('microphone')).resolves.toBe('blocked')
    expect(mocks.microphoneRequest).toHaveBeenCalledExactlyOnceWith({ permissions: ['microphone'] })
  })
})

describe('Android notification categories', () => {
  it('names the ones in use in the app\'s language, follows a language change, and drops the unused ones', async () => {
    mocks.tidyChannels.mockResolvedValue(undefined)
    await capacitorPlatform.androidNotificationSettings!.tidy()
    const { applyLocalePreference } = await import('../../../../apps/desktop/src/i18n/runtime')
    applyLocalePreference('en-US', false)
    await capacitorPlatform.androidNotificationSettings!.tidy()

    const [[chinese], [english]] = mocks.tidyChannels.mock.calls
    const names = (call: { channels: Array<{ id: string; name: string }> }) => Object.fromEntries(call.channels.map(channel => [channel.id, channel.name]))
    expect(names(chinese)).toEqual({
      'gugu-alerts': '消息', 'gugu-alerts-quiet-v2': '静音消息',
      'anuradev-capacitor-background-mode-id-v3-silent': '后台运行',
    })
    expect(names(english)).toEqual({
      'gugu-alerts': 'Messages', 'gugu-alerts-quiet-v2': 'Silent messages',
      'anuradev-capacitor-background-mode-id-v3-silent': 'Background running',
    })
    expect(chinese.retired).toEqual(['default', 'gugu-alerts-quiet', 'anuradev-capacitor-background-mode-id-v3', 'phone-agent-host'])
    // A category that is in use is never removed: removing it would lose what the person chose for it.
    expect(chinese.retired.filter((id: string) => id in names(chinese))).toEqual([])
  })

})

describe('capacitor showNotification', () => {
  it('reports "not shown" without posting or prompting when the system has not granted notifications', async () => {
    mocks.notificationsCheck.mockResolvedValue({ display: 'denied' })
    const result = await capacitorPlatform.showNotification({ title: 'agent finished' })
    expect(result).toMatchObject({ displayed: false, error: 'NOTIFICATIONS_NOT_GRANTED' })
    expect(mocks.schedule).not.toHaveBeenCalled()
    expect(mocks.createChannel).not.toHaveBeenCalled()
    expect(mocks.notificationsRequest).not.toHaveBeenCalled()
  })

  it('uses the confirmed remote outlet for background chat/task, retaining local tests and foreground delivery', async () => {
    mocks.notificationsCheck.mockResolvedValue({ display: 'granted' })
    setAndroidPushConfirmed(true)
    for (const payload of [{ title: 'chat', chatId: 'chat-1' }, { title: 'task', kind: 'task_attention' as const }]) {
      await expect(capacitorPlatform.showNotification(payload)).resolves.toMatchObject({ displayed: false, error: 'APP_NOT_ACTIVE' })
    }
    expect(mocks.schedule).not.toHaveBeenCalled()
    await expect(capacitorPlatform.showNotification({ title: 'settings test' })).resolves.toMatchObject({ displayed: true })
    mocks.appState.mockResolvedValue({ isActive: true })
    await expect(capacitorPlatform.showNotification({ title: 'foreground', chatId: 'chat-1' })).resolves.toMatchObject({ displayed: true })
    setAndroidPushConfirmed(false)
  })
  it('posts immediately, never as an exact alarm, on the sound or quiet channel; channels are created once', async () => {
    mocks.notificationsCheck.mockResolvedValue({ display: 'granted' })

    await expect(capacitorPlatform.showNotification({ title: 'agent finished', body: 'done', chatId: 'chat-1' }))
      .resolves.toMatchObject({ displayed: true })
    await capacitorPlatform.showNotification({ title: 'new message', silent: true })

    expect(mocks.createChannel).toHaveBeenCalledTimes(1)
    expect(mocks.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'gugu-alerts', importance: 4 }))
    expect(mocks.ensureQuietChannel).toHaveBeenCalledTimes(1)

    const [loud] = mocks.schedule.mock.calls[0][0].notifications
    const [quiet] = mocks.schedule.mock.calls[1][0].notifications
    expect(loud).toMatchObject({
      title: 'agent finished',
      body: 'done',
      channelId: 'gugu-alerts',
      isExactNotification: false,
      extra: { chatId: 'chat-1' },
    })
    expect(loud.schedule).toBeUndefined()
    expect(quiet).toMatchObject({ channelId: 'gugu-alerts-quiet-v2', foreground: true, isExactNotification: false, body: '' })
    expect(quiet.id).not.toBe(loud.id)
  })

  it('uses the real alert channel for status and asks Android to open the matching settings', async () => {
    mocks.readNotificationStatus.mockResolvedValue({ enabled: true, importance: 3 })
    await expect(capacitorPlatform.androidNotificationSettings!.read(true)).resolves.toEqual({ enabled: true, importance: 3 })
    expect(mocks.readNotificationStatus).toHaveBeenCalledWith({ alertChannelId: 'gugu-alerts', silent: true })
    await capacitorPlatform.androidNotificationSettings!.open(false, false)
    expect(mocks.openNotificationChannel).toHaveBeenCalledWith({ alertChannelId: 'gugu-alerts', silent: false, appWide: false })
  })
})

describe('capacitor openSystemPermissionSettings', () => {
  it('opens the app notification page for notifications and app details for the camera', async () => {
    mocks.openSettings.mockResolvedValue({ status: true })
    await expect(capacitorPlatform.openSystemPermissionSettings('notifications')).resolves.toBe(true)
    await expect(capacitorPlatform.openSystemPermissionSettings('camera')).resolves.toBe(true)
    expect(mocks.openSettings.mock.calls[0][0]).toMatchObject({ optionAndroid: 'app_notification' })
    expect(mocks.openSettings.mock.calls[1][0]).toMatchObject({ optionAndroid: 'application_details' })
    await capacitorPlatform.openSystemPermissionSettings('microphone')
    expect(mocks.openSettings.mock.calls[2][0]).toMatchObject({ optionAndroid: 'application_details' })
  })

  it('passes a failed jump back so the page can say where to go instead', async () => {
    mocks.openSettings.mockResolvedValue({ status: false })
    await expect(capacitorPlatform.openSystemPermissionSettings('camera')).resolves.toBe(false)
  })
})

it('opens the iOS app settings from the microphone denial action', async () => {
  const { iosPlatform } = await import('../../../../apps/desktop/src/platform/ios')
  mocks.openIOSSettings.mockResolvedValue({ status: true })
  await expect(iosPlatform.openSystemPermissionSettings('microphone')).resolves.toBe(true)
  await expect(iosPlatform.openSystemPermissionSettings('camera')).resolves.toBe(false)
  expect(mocks.openIOSSettings).toHaveBeenCalledExactlyOnceWith({ option: 'App' })
})

/**
 * product spec 的「后台守着」。实测过的事实:安卓把咕咕切到后台之后 5 秒就断了它的网,
 * 约一分钟后连页面里的定时器都冻住 —— 所以这个开关开没开,决定了「切后台还能不能收到提醒」。
 */
describe('background watch', () => {
  beforeEach(async () => {
    mocks.bgEnable.mockResolvedValue(undefined)
    mocks.describeOngoing.mockResolvedValue(undefined)
    mocks.bgDisable.mockResolvedValue(undefined)
    // 适配器里的「已经生效的状态」是模块级的,跨用例会串 —— 每条用例先归零再数调用次数。
    await capacitorPlatform.setBackgroundWatch(null)
    mocks.bgEnable.mockClear()
    mocks.bgDisable.mockClear()
    mocks.describeOngoing.mockClear()
  })

  it('tells the notification the facts, starts the service once, and stops on null', async () => {
    await capacitorPlatform.setBackgroundWatch(watching(1))
    expect(mocks.describeOngoing).toHaveBeenLastCalledWith({ ...watching(1), locale: 'zh-CN' })
    expect(mocks.bgEnable).toHaveBeenCalledTimes(1)
    // 后台时告诉 WebView「你还看得见」,否则 Chromium 把页面里的定时器冻掉,保活就断了。
    expect(mocks.bgEnable.mock.calls[0][0]).toEqual({ silent: true, disableWebViewOptimization: true })
    // 先说事实再起服务:服务一起来就照它写通知。
    expect(mocks.describeOngoing.mock.invocationCallOrder[0]).toBeLessThan(mocks.bgEnable.mock.invocationCallOrder[0]!)

    // 台数变了只改事实 —— ❌ 关了再开:那会断一次连接,还让常驻通知闪一下。
    await capacitorPlatform.setBackgroundWatch(watching(2))
    expect(mocks.describeOngoing).toHaveBeenLastCalledWith({ ...watching(2), locale: 'zh-CN' })
    expect(mocks.bgEnable).toHaveBeenCalledTimes(1)

    await capacitorPlatform.setBackgroundWatch(null)
    expect(mocks.bgDisable).toHaveBeenCalledTimes(1)
  })

  it('rewords the notification when the App language changes', async () => {
    await capacitorPlatform.setBackgroundWatch(watching(1))
    const { applyLocalePreference } = await import('../../../../apps/desktop/src/i18n/runtime')
    applyLocalePreference('en-US', false)
    await vi.waitFor(() => expect(mocks.describeOngoing).toHaveBeenLastCalledWith({ ...watching(1), locale: 'en-US' }))
    expect(mocks.bgEnable).toHaveBeenCalledTimes(1)
  })

  /*
   * 这条钉的是一次**实测抓到的真 bug**:React 的 effect 重挂会在同一拍里先清理、再 setup,
   * 于是同一毫秒内先后要求「关掉」和「开着」。两条都是异步派发给原生层,谁后落地不保证 ——
   * 2026-09-16 实测 logcat 里 disable(00:45:07.979) 落在 enable(.984) 之后,前台服务被关掉,
   * 一分钟后安卓把整个进程冻了(`freezing … app.gugu.chat`),那一轮提醒彻底没到,
   * 而且这件事在产品里没有任何地方显形。
   */
  it('survives an effect remount: a same-tick off/on pair must not reach the plugin at all', async () => {
    await capacitorPlatform.setBackgroundWatch(watching(1))
    expect(mocks.bgEnable).toHaveBeenCalledTimes(1)

    // 清理与 setup 同一拍发出,❌ 不 await 中间那一个 —— 真实调用点就是这样。
    const off = capacitorPlatform.setBackgroundWatch(null)
    const on = capacitorPlatform.setBackgroundWatch(watching(1))
    await Promise.all([off, on])

    expect(mocks.bgDisable).not.toHaveBeenCalled()
    expect(mocks.bgEnable).toHaveBeenCalledTimes(1)
    expect(mocks.describeOngoing).toHaveBeenCalledTimes(1)
  })

  it('still ends up off when off is the last word', async () => {
    await capacitorPlatform.setBackgroundWatch(watching(1))
    const a = capacitorPlatform.setBackgroundWatch(watching(2))
    const b = capacitorPlatform.setBackgroundWatch(null)
    await Promise.all([a, b])
    expect(mocks.bgDisable).toHaveBeenCalledTimes(1)
    // 中间那个「2 台」是过路状态,人从来没看到过 —— ❌ 不必为它发一次原生调用。
    expect(mocks.describeOngoing).toHaveBeenCalledTimes(1)
  })

  it('reads the battery row the way the user means it: not being optimized is what counts as on', async () => {
    mocks.batteryCheck.mockResolvedValue({ enabled: true })
    await expect(capacitorPlatform.checkSystemPermission('batteryOptimization')).resolves.toBe('prompt')
    mocks.batteryCheck.mockResolvedValue({ enabled: false })
    await expect(capacitorPlatform.checkSystemPermission('batteryOptimization')).resolves.toBe('granted')
    // 系统那个确认框可以反复弹,所以这一行永远点得动 —— ❌ 不会退化成 blocked 的死按钮。
    expect(systemPermissionAction('prompt')).toBe('request')
  })
})

describe('capability gate', () => {
  it('each host reports the rows it can serve; unreadable is said out loud, never invented', async () => {
    expect(capacitorPlatform.systemPermissions).toEqual(['notifications', 'camera', 'batteryOptimization', 'microphone'])
    expect(capacitorPlatform.capabilities.notifications).toBe(true)
    expect(webPlatform.systemPermissions).toEqual([])
    // 桌面按「这个系统有没有那一页可跳」决定列哪几行;状态读不到写「查不到」,不是不列的理由。
    expect(desktopSystemPermissions('mac')).toEqual(['notifications', 'fileAccess'])
    expect(desktopSystemPermissions('win')).toEqual(['notifications'])
    expect(desktopSystemPermissions('linux')).toEqual([])
    await expect(electronPlatform.checkSystemPermission('notifications')).resolves.toBe('unreadable')
    await expect(webPlatform.checkSystemPermission('notifications')).rejects.toThrow()
  })
})

it.each(['other', 'owner'])('does not deliver an old wait after permission resolves under a new login as %s', async next => {
  mocks.waitOwner.mockResolvedValue(undefined)
  mocks.waits.mockResolvedValue(undefined)
  const pending = Promise.withResolvers<{ display: string }>()
  mocks.notificationsCheck.mockReturnValueOnce(pending.promise).mockResolvedValue({ display: 'granted' })
  const old = new AbortController()
  const first = capacitorPlatform.openWaitCard!('owner', old.signal)(['old'], true, false)
  expect(mocks.notificationsCheck).toHaveBeenCalledOnce()
  old.abort()
  const current = new AbortController()
  await capacitorPlatform.openWaitCard!(next, current.signal)(['new'], true, false)
  pending.resolve({ display: 'granted' })
  await first
  expect(mocks.waits).toHaveBeenCalledOnce()
  expect(mocks.waits).toHaveBeenCalledWith(expect.objectContaining({ accountId: next, lines: ['new'] }))
  expect(mocks.waitOwner.mock.calls[0][0].scope).not.toBe(mocks.waitOwner.mock.calls[2][0].scope)
  current.abort()
})
