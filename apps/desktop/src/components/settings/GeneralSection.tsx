import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { useTranslation } from 'react-i18next'
import { SUPPORTED_LOCALES, useLocale, type LocalePreference } from '@/i18n'
import { useTheme } from '../../store/theme'
import { useMobileShell } from '../../hooks/useMobileShell'
import { Button } from '../ui/Button'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import {
  ANDROID_NOTIFICATION_PROBLEM_COPY, androidNotificationProblem, openAndroidNotificationSettings,
  sendTestNotification, type AndroidNotificationProblem,
} from '../../lib/notificationDiagnostics'
import { useAppActive } from '../../lib/onScreenChat'
import { useReplica } from '../../lib/replica'
import { useSystemPermissionStates } from '../../lib/systemPermissions'
import { platform } from '../../platform'
import type { SystemPermission } from '../../platform/types'
import { useDevicePreferences, writeDevicePreferences } from '../../lib/devicePreferences'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow, Toggle } from './SettingsPrimitives'
import { SettingsChoice } from './SettingsChoice'
import { Unknown } from '../ui/Unknown'
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key'
import { useTerminalEnabled } from '@renderer/features/settings/use-terminal-enabled'
import { HelpImproveSettingGroup } from '../HelpImprove'
import { AndroidChatBatteryGuidance } from './AndroidChatBatteryGuidance'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { useGroupDetailsEntryHint } from '../../lib/messages/groupDetailsEntryHint'

const LANGUAGE_OPTIONS: readonly LocalePreference[] = ['system', ...SUPPORTED_LOCALES]
const THEME_OPTIONS = ['light', 'dark', 'system'] as const

/**
 * @@@5301 通知开关按**来源**排行:一行 = 一类发给你的东西,而不是一行 = 一个抽象层级。
 *
 * 刻意**没有**单独的「系统横幅」开关:聊天这一路唯一的出口就是系统横幅,再加一个总开关,
 * 它和「聊天消息通知」就是同一件事的两个名字 —— 关掉其一另一个必然失效。
 * 那种开关正是本票要删掉的 `requests` 那类死字段,❌ 别为了和任务面板层数对齐把它造出来。
 */
const NOTIFICATION_ROWS: ReadonlyArray<{
  key: 'chatMessages' | 'chatSound'
  labelKey: string
  descriptionKey?: string
  ariaKey: string
}> = [
  {
    key: 'chatMessages',
    labelKey: 'settings.general.notificationsChat',
    descriptionKey: 'settings.general.notificationsChatDescription',
    ariaKey: 'settings.general.notificationsChatAria',
  },
  {
    key: 'chatSound',
    labelKey: 'settings.general.notificationsSound',
    ariaKey: 'settings.general.notificationsSoundAria',
  },
]

// 前三种是**系统给的**结论(见 lib/notificationDiagnostics.ts)。
// ⚠️ 系统给的原因**只进日志**(主进程 notificationLogger),❌ 不拼进用户可见文案 ——
// scripts/checks/user-copy-leak-check.mts 的 copy-leaks-internal-detail 就是拦这个的:
// "Notifications are not allowed for this application" 对用户不可操作,他要的是下一步怎么办。
const NOTIFICATION_HINT_KEYS = {
  accepted: 'settings.general.notificationsTestSent',
  rejected: 'settings.general.notificationsTestRejected',
  unsupported: 'settings.general.notificationsTestFailed',
} as const
/**
 * 安卓 App 上的同一组提示(product spec)。桌面那组讲的是 macOS 的「提醒样式」和
 * 「左边那个按钮」,手机上既没有那个概念、也没有那个布局。
 */
const MOBILE_NOTIFICATION_HINT_KEYS: Record<keyof typeof NOTIFICATION_HINT_KEYS, string> = {
  accepted: 'settings.general.notificationsTestSentMobile',
  rejected: 'settings.general.notificationsTestRejectedMobile',
  unsupported: 'settings.general.notificationsTestFailed',
}
const NOTIFICATION_PERMISSION: readonly SystemPermission[] = ['notifications']

/**
 * 通用:语言 + 外观(浅 / 深 / 跟随系统) + 通知 (+ 托盘角标)。通知是这一页的一个分组,不是顶层导航项。
 * 配色「主题」不在这一页:owner 11-26 挪到「界面」最上面(会话页画的那一格)。
 * @@@sidebar-tint 侧栏渐进底色**不在这一页** —— 2026-09-18 owner 把它归到会话页的设置里
 * (设置合一后是会话页画的「界面」那一格,features/settings/components/SidebarTintRow.tsx),真值在这台设备的偏好里(lib/devicePreferences.ts)。
 */
export function GeneralSection({ onOpenPermissions }: { onOpenPermissions: () => void }) {
  const { t } = useTranslation('main')
  const { preference: themePreference, setTheme } = useTheme()
  const mobile = useMobileShell()
  const { preference, setPreference } = useLocale()
  const devicePreferences = useDevicePreferences()
  const groupDetailsEntryHint = useGroupDetailsEntryHint()
  const confirmSendLabel = translateSessionMessage('settings.confirmBeforeCancelAndSend')

  return (
    <SettingsPage>
      <SettingsGroup>
        <SettingsRow
          title={<label htmlFor="settings-language">{t('settings.general.language')}</label>}
          control={<SettingsChoice id="settings-language" label={t('settings.general.language')} mobile={mobile}
            value={preference} onChange={setPreference}
            options={LANGUAGE_OPTIONS.map(value => ({ value, label: t(`settings.general.languageOptions.${value}`) }))} />}
        />
        {/* 主题开关放在通用页。三种偏好(浅/深/跟随系统)——选中态画的是**偏好**不是真值,
            「跟随系统」在系统当下为浅色时解析出来也是 light,照真值画会把高亮落在「浅色」上。
            单选、每次只有一个选中。手机复用用量页的分段胶囊，桌面保留独立选项按钮。 */}
        <SettingsRow
          title={t('settings.general.theme')}
          control={mobile ? (
            <div className="[&_.gg-segtab]:min-h-[var(--control-h-touch)]">
              <SegmentedTabs ariaLabel={t('settings.general.theme')} value={themePreference} onChange={setTheme}
                items={THEME_OPTIONS.map(value => ({ value, label: t(`settings.general.${value}`) }))} />
            </div>
          ) : (
            <div role="radiogroup" aria-label={t('settings.general.theme')} className="flex gap-[var(--spacing-xs)]">
              {THEME_OPTIONS.map((themeOption) => (
                <Button
                  key={themeOption}
                  variant="option"
                  size="sm"
                  role="radio"
                  aria-checked={themePreference === themeOption}
                  onClick={() => setTheme(themeOption)}
                >
                  {t(`settings.general.${themeOption}`)}
                </Button>
              ))}
            </div>
          )}
        />
      </SettingsGroup>

      {platform.kind === 'capacitor' && <SettingsGroup>
        <SettingsRow title={confirmSendLabel} control={<Toggle
          ariaLabel={confirmSendLabel}
          checked={devicePreferences.confirmBeforeCancelAndSend}
          onChange={confirmBeforeCancelAndSend => writeDevicePreferences({ confirmBeforeCancelAndSend })}
        />} />
      </SettingsGroup>}

      <SettingsGroup title={t('settings.general.composerHints')}>
        <SettingsRow title={t('settings.general.composerListeningHint')} description={t('settings.general.composerListeningHintDescription')}
          control={<Toggle ariaLabel={t('settings.general.composerListeningHint')} checked={devicePreferences.composerListeningHint}
            onChange={composerListeningHint => writeDevicePreferences({ composerListeningHint })} />} />
        <SettingsRow title={t('settings.general.composerMentionHint')} description={t('settings.general.composerMentionHintDescription')}
          control={<Toggle ariaLabel={t('settings.general.composerMentionHint')} checked={devicePreferences.composerMentionHint}
            onChange={composerMentionHint => writeDevicePreferences({ composerMentionHint })} />} />
        <SettingsRow title={t('settings.general.groupDetailsEntryHint')} description={t('settings.general.groupDetailsEntryHintDescription')}
          control={<Toggle ariaLabel={t('settings.general.groupDetailsEntryHint')} checked={groupDetailsEntryHint}
            onChange={groupDetailsEntryHint => writeDevicePreferences({ groupDetailsEntryHint })} />} />
      </SettingsGroup>

      {/* @@@5301 通知。这一节**只管咕咕主界面这条链**(聊天新消息 + IM 侧 agent 会话的运行事件);
          会话页 agent 的通知是另一条独立的链、归任务设置面板。两个面板是既定结构,❌ 不要合并。 */}
      <NotificationSettingsGroup devicePreferences={devicePreferences} onOpenPermissions={onOpenPermissions} />

      {/* 终端开关:默认关,普通用户不需要知道终端是什么。开着 = 终端的入口与界面全部回来、新任务走编程;
          它取代了原来的「通用 / 编程」手动切换。只管人看不看得到,❌ 管 agent 自己跑 pty。
          手机上没有本机的会话运行时,不出现。与会话页读的是同一个设置读模型,拨了那边立刻跟着变。 */}
      {platform.capabilities.agentRuntime ? <TerminalGroup /> : null}

      {/* @@@5295 托盘角标。它数的是**未读聊天消息**(#6433),但它是窗口外观不是通知,所以自成一组 ——
          ❌ 别并进上面的通知组:关掉角标不等于关掉通知,反过来也是。
          只在有托盘角标的宿主上出现(能力位 badge,目前只有桌面):手机上没有托盘,一个拨了也不会有任何
          变化的开关就是 fake。 */}
      {platform.capabilities.badge && (
        <SettingsGroup title={t('settings.general.trayBadge')}>
          <SettingsRow
            title={t('settings.general.trayBadgeEnabled')}
            control={(
              <Toggle
                checked={devicePreferences.trayBadge}
                onChange={(on) => writeDevicePreferences({ trayBadge: on })}
                ariaLabel={t('settings.general.trayBadgeAria')}
              />
            )}
          />
        </SettingsGroup>
      )}

      <HelpImproveSettingGroup />
    </SettingsPage>
  )
}

function NotificationSettingsGroup({ devicePreferences, onOpenPermissions }: {
  devicePreferences: Pick<ReturnType<typeof useDevicePreferences>, 'chatMessages' | 'chatSound'>
  onOpenPermissions: () => void
}) {
  const { t } = useTranslation('main')
  // product spec:手机上「通用 → 通知」同时如实显示系统权限;读不到真值的宿主上恒为空、不渲染。
  const {
    states: systemNotificationStates,
    refresh: refreshSystemNotificationState,
  } = useSystemPermissionStates(NOTIFICATION_PERMISSION)
  const [notificationTest, setNotificationTest] = useState<{
    kind: keyof typeof NOTIFICATION_HINT_KEYS
    silent?: boolean
  } | null>(null)
  const [bannerSeen, setBannerSeen] = useState<boolean | null>(null)
  const [settingsUnavailable, setSettingsUnavailable] = useState(false)
  const ios = platform.kind === 'capacitor' && Capacitor.getPlatform() === 'ios'
  const openNotificationSettings = async () => {
    if (!ios) return onOpenPermissions()
    setSettingsUnavailable(false)
    try {
      setSettingsUnavailable(!(await platform.openSystemPermissionSettings('notifications')))
    } catch {
      setSettingsUnavailable(true)
    }
  }
  const foreground = useAppActive()
  const testSilent = notificationTest?.silent
  const reading = useReplica(androidNotificationProblem, testSilent === undefined ? null : [testSilent], { read: foreground })
  const androidProblem = reading.state === 'value' ? reading.value.problem : undefined
  useEffect(() => {
    if (testSilent !== undefined && foreground) void androidNotificationProblem.refresh(testSilent)
  }, [foreground, testSilent])
  const notificationBlocked = systemNotificationStates.notifications === 'prompt'
    || systemNotificationStates.notifications === 'blocked'
  const notificationHint = notificationTest?.kind

  if (platform.kind === 'capacitor' && !platform.capabilities.notifications) return null
  return (
    <SettingsGroup
      title={t('settings.general.notifications')}
      note={t('settings.general.notificationsScope')}
      footer={notificationHint && <NotificationTestFeedback
        problem={androidProblem}
        kind={notificationHint}
        silent={testSilent}
        bannerSeen={bannerSeen}
        onBannerSeen={setBannerSeen}
      />}
    >
      {/* 系统权限的**状态与开关入口只在「权限」页**(product spec)。owner 2026-09-15:
          「手机端通用这有通知,怎么权限这还有通知,这是我困糊的点」—— 同一个事实只显示一处。
          只有系统确实拦着时才出这一行指路;读不到系统状态的宿主上不出现 —— 不知道就不说。 */}
      {notificationBlocked && androidProblem !== 'app-disabled' && (
        <SettingsRow
          data-testid="settings-notifications-blocked"
          stack
          description={t('settings.general.notificationsBlocked')}
          control={(
            <>
              <Button variant="secondary" size="sm" onClick={() => { void openNotificationSettings() }}>
                {ios ? t('devices.deviceActions.openSystemSettings', { ns: 'settings' }) : t('settings.general.notificationsBlockedAction')}
              </Button>
              {settingsUnavailable && <SettingsNote role="status">
                {t('settings.permissions.settingsUnreachable', { name: t('settings.permissions.notifications') })}
              </SettingsNote>}
            </>
          )}
        />
      )}
      {NOTIFICATION_ROWS.map((row) => (
        <SettingsRow
          key={row.key}
          title={t(row.labelKey)}
          description={row.descriptionKey ? t(row.descriptionKey) : undefined}
          control={(
            <Toggle
              checked={devicePreferences[row.key]}
              onChange={(on) => writeDevicePreferences({ [row.key]: on })}
              ariaLabel={t(row.ariaKey)}
            />
          )}
        />
      ))}
      {devicePreferences.chatMessages && platform.systemPermissions.includes('batteryOptimization')
        ? <AndroidChatBatteryGuidance /> : null}
      {/* @@@5301 自验出口。开关只表达「用户想不想收」,能不能真的弹出来由系统权限说了算。
          Electron 读不到 macOS 的通知授权状态,所以给一个能自己动手验的出口:点一下,看横幅出不出来 ——
          出来了 = 整条链通;没出来 = 卡在系统设置那一层,而不是这几个开关。 */}
      <SettingsRow
        stack
        title={t('settings.general.notificationsTest')}
        control={(
          <Button
            variant="secondary"
            size="sm"
            aria-label={t('settings.general.notificationsTestAria')}
            onClick={() => {
              const silent = platform.androidNotificationSettings ? !devicePreferences.chatSound : undefined
              void sendTestNotification(silent).then(async result => {
                if (silent !== undefined) await androidNotificationProblem.fetch(silent)
                setBannerSeen(null)
                setNotificationTest({ kind: result.kind, silent })
                void refreshSystemNotificationState()
              })
            }}
          >
            {t('settings.general.notificationsTestAction')}
          </Button>
        )}
      />
    </SettingsGroup>
  )
}

interface NotificationTestFeedbackProps {
  problem: AndroidNotificationProblem | null | undefined
  kind: keyof typeof NOTIFICATION_HINT_KEYS
  bannerSeen: boolean | null
  onBannerSeen: (seen: boolean) => void
}

function NotificationTestFeedback({ silent, ...feedback }: NotificationTestFeedbackProps & { silent: boolean | undefined }) {
  const { t } = useTranslation('main')
  if (silent !== undefined) return <AndroidNotificationTestFeedback {...feedback} silent={silent} />
  const hints = platform.kind === 'capacitor' ? MOBILE_NOTIFICATION_HINT_KEYS : NOTIFICATION_HINT_KEYS
  return <SettingsNote role="status">{t(hints[feedback.kind])}</SettingsNote>
}

function AndroidNotificationTestFeedback({ problem, kind, silent, bannerSeen, onBannerSeen }: NotificationTestFeedbackProps & { silent: boolean }) {
  const { t } = useTranslation('main')
  const open = () => { void openAndroidNotificationSettings(silent, problem) }
  if (!problem && kind === 'accepted' && bannerSeen === null) return <div>
    <SettingsNote role="status">{t('settings.general.notificationsAndroidAsk')}</SettingsNote>
    <div className="mt-2 flex gap-2">
      <Button variant="secondary" size="sm" onClick={() => onBannerSeen(true)}>
        {t('settings.general.notificationsAndroidYes')}
      </Button>
      <Button variant="secondary" size="sm" onClick={() => { onBannerSeen(false); open() }}>
        {t('settings.general.notificationsAndroidNo')}
      </Button>
    </div>
  </div>
  if (!problem && kind === 'accepted' && bannerSeen) return <SettingsNote role="status">
    {t('settings.general.notificationsAndroidSeen')}
  </SettingsNote>
  const copy = problem ? ANDROID_NOTIFICATION_PROBLEM_COPY[problem]
    : kind === 'accepted' ? 'settings.general.notificationsAndroidBannerSettings'
    : 'settings.general.notificationsAndroidUnconfirmed'
  return <div>
    <SettingsNote role="status">{t(copy)}</SettingsNote>
    <div className="mt-2">
      <Button variant="secondary" size="sm" onClick={open}>
        {t('settings.general.notificationsAndroidOpen')}
      </Button>
    </div>
  </div>
}

/** 本机 `terminal.enabled` 的那一行(设置服务本地那份,❌ 跟着机器设置页选的机器走)。 */
function TerminalGroup() {
  const { t } = useTranslation('main')
  const enabled = useTerminalEnabled()
  const { update } = useAppSettingsKey('terminal')
  return (
    <SettingsGroup>
      <SettingsRow
        title={t('settings.general.terminal')}
        description={t('settings.general.terminalDescription')}
        control={enabled.state === 'value' ? (
          <Toggle
            checked={enabled.value}
            onChange={(next) => update({ enabled: next })}
            ariaLabel={t('settings.general.terminal')}
          />
        ) : <Unknown className="h-5 w-8 flex-none rounded-[var(--radius-capsule)]" />}
      />
    </SettingsGroup>
  )
}
