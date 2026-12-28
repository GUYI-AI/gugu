import { useEffect, useRef, useState } from 'react'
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
import { useOwnUserSetting } from '../../lib/ownSettings'
import { sandboxRuleOn, sandboxRuleRequired, writeSandboxRule } from '../../lib/groups/sandboxRule'
import { messageForUser } from '../../lib/userFacingError'
import { useAuth } from '../../store/auth'
import { changeSystemPermission, useSystemPermissionStates } from '../../lib/systemPermissions'
import { platform } from '../../platform'
import type { SystemPermission, SystemPermissionState } from '../../platform/types'
import { useDevicePreferences, writeDevicePreferences } from '../../lib/devicePreferences'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow, Toggle } from './SettingsPrimitives'
import { SettingsChoice } from './SettingsChoice'
import { Unknown } from '../ui/Unknown'
import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key'
import { useTerminalEnabled } from '@renderer/features/settings/use-terminal-enabled'
import { HelpImproveSettingGroup } from '../HelpImprove'
import { PhoneNotificationRows } from '@/mobile/local-agent/PhoneNotificationRows'
import { useGroupDetailsEntryHint } from '../../lib/messages/groupDetailsEntryHint'
import { VOICE_INPUT_LANGUAGES } from '../../../shared/device-preferences'

const LANGUAGE_OPTIONS: readonly LocalePreference[] = ['system', ...SUPPORTED_LOCALES]
const THEME_OPTIONS = ['light', 'dark', 'system'] as const
const COMPOSER_HINTS = ['composerListeningHint', 'composerMentionHint'] as const

/**
 * @@@5301 通知开关按来源排列。系统横幅是聊天消息的唯一出口，共用「聊天消息通知」开关。
 */
// ❌ A separate system-banner switch would name the same outlet twice. Turning either one off would silently defeat the other.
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

// 系统诊断原因只进日志。用户文案给可执行的下一步，由 copy-leaks-internal-detail 把关。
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
export function GeneralSection() {
  const { t } = useTranslation('main')
  // 选中态看偏好：系统此刻是浅色时，跟随系统也不能把高亮落在「浅色」。
  const { preference: themePreference, setTheme } = useTheme()
  const mobile = useMobileShell()
  const { preference, setPreference } = useLocale()
  const devicePreferences = useDevicePreferences()
  const groupDetailsEntryHint = useGroupDetailsEntryHint()
  const themeLabel = t('settings.general.theme')
  const themeChoices = THEME_OPTIONS.map(value => ({ value, label: t(`settings.general.${value}`) }))

  return (
    <SettingsPage>
      <SettingsGroup>
        <SettingsRow
          title={<label htmlFor="settings-language">{t('settings.general.language')}</label>}
          control={<SettingsChoice id="settings-language" label={t('settings.general.language')} mobile={mobile}
            value={preference} onChange={setPreference}
            options={LANGUAGE_OPTIONS.map(value => ({ value, label: t(`settings.general.languageOptions.${value}`) }))} />}
        />
        <SettingsRow
          className="gg-phone-preference-value"
          stack={mobile ? undefined : 'wrap'}
          title={<label htmlFor="settings-voice-input-language">{t('settings.general.voiceInputLanguage')}</label>}
          description={t('settings.general.voiceInputLanguageDescription')}
          control={<SettingsChoice id="settings-voice-input-language" label={t('settings.general.voiceInputLanguage')} mobile={mobile}
            value={devicePreferences.voiceInputLanguage} onChange={voiceInputLanguage => writeDevicePreferences({ voiceInputLanguage })}
            options={VOICE_INPUT_LANGUAGES.map(value => ({ value, label: t(`settings.general.voiceInputLanguageOptions.${value}`) }))} />}
        />
        {/* Appearance: the label on top, its options below (designer 12-12).
            The choice follows the preference: a system preference that resolves to light still selects System. */}
        <SettingsRow className="gg-phone-appearance" title={themeLabel} stack control={
          <div className={mobile ? 'w-full min-w-0 [&_.gg-segtabs]:flex-wrap [&_.gg-segtab]:min-h-[var(--control-h-touch)]' : undefined}>
            <SegmentedTabs ariaLabel={themeLabel} value={themePreference} onChange={setTheme} items={themeChoices} />
          </div>
        } />
      </SettingsGroup>

      <SettingsGroup title={t('settings.general.composerHints')} data-testid="settings-general-hints">
        {COMPOSER_HINTS.map(key => {
          const label = t(`settings.general.${key}`)
          return <SettingsRow key={key} data-phone-composer-hint={mobile ? key : undefined} className="gg-phone-general-switch-row" title={label} description={t(`settings.general.${key}Description`)}
            control={<Toggle ariaLabel={label} checked={devicePreferences[key]}
              onChange={on => writeDevicePreferences({ [key]: on })} />} />
        })}
        <SettingsRow className="gg-phone-general-switch-row" title={t('settings.general.groupDetailsEntryHint')} description={t('settings.general.groupDetailsEntryHintDescription')}
          control={<Toggle ariaLabel={t('settings.general.groupDetailsEntryHint')} checked={groupDetailsEntryHint}
            onChange={groupDetailsEntryHint => writeDevicePreferences({ groupDetailsEntryHint })} />} />
      </SettingsGroup>

      <SandboxRuleGroup />

      {/* @@@5301 通知。这一节**只管咕咕主界面这条链**(聊天新消息 + IM 侧 agent 会话的运行事件);
          会话页 agent 的通知是另一条独立的链、归任务设置面板。两个面板是既定结构,❌ 不要合并。 */}
      {/* 手机上这一组是单独的「通知」页(NotificationsSection)。 */}
      {platform.kind !== 'capacitor' && <NotificationSettingsGroup devicePreferences={devicePreferences} />}

      {/* 本机终端开关与会话页共用设置:打开恢复终端入口和编程模式;关着谁也建不出新的终端会话。 */}
      {platform.capabilities.agentRuntime ? <TerminalGroup /> : null}

      {/* @@@5295 有托盘的宿主才有未读消息角标。角标的可见性独立于通知开关。 */}
      {platform.capabilities.badge && (
        <SettingsGroup title={t('settings.general.trayBadge')}>
          <SettingsRow
            title={t('settings.general.trayBadgeEnabled')}
            control={(
              <Toggle checked={devicePreferences.trayBadge} ariaLabel={t('settings.general.trayBadgeAria')}
                onChange={trayBadge => writeDevicePreferences({ trayBadge })} />
            )}
          />
        </SettingsGroup>
      )}

      <HelpImproveSettingGroup />
    </SettingsPage>
  )
}

/**
 * The sandbox rule (@@@invite-confirm) is the account's own: unlike the rows above it, it holds on every device.
 * An organization that turned it on decides: the switch then shows on and is not the person's to change.
 */
function SandboxRuleGroup() {
  const { t } = useTranslation('main')
  const userId = useAuth().user?.id ?? null
  const own = useOwnUserSetting(userId, sandboxRuleOn)
  const required = useReplica(sandboxRuleRequired, userId ? [] : null)
  const forced = required.state === 'value' && required.value === true
  const on = forced || required.state !== 'value' ? required : own
  const [failed, setFailed] = useState('')
  const change = (next: boolean) => {
    if (!userId) return
    setFailed('')
    writeSandboxRule(userId, next).catch((error: unknown) => setFailed(messageForUser(error)))
  }
  const failure = failed || (on.state === 'error' ? messageForUser(on.error) : '')
  const title = t('settings.general.sandboxRule')
  if (required.state === 'value' && required.value === null) return null
  return (
    <SettingsGroup>
      <SettingsRow data-testid="settings-general-sandbox-rule" className="gg-phone-general-switch-row" title={title} description={forced ? t('settings.general.sandboxRuleRequired') : undefined}
        control={on.state === 'value' ? <Toggle ariaLabel={title} checked={on.value === true} disabled={forced} onChange={change} />
          : <Unknown className="h-5 w-8 flex-none rounded-[var(--radius-capsule)]" />}>
        {failure ? <SettingsNote tone="danger">{failure}</SettingsNote> : null}
      </SettingsRow>
    </SettingsGroup>
  )
}

/** 手机「我的 → 通知」:消息要到得了的那几项系统权限和咕咕自己的开关,都在这一页。 */
export function NotificationsSection() {
  return <SettingsPage data-testid="settings-notifications">
    <NotificationSettingsGroup devicePreferences={useDevicePreferences()} />
  </SettingsPage>
}

function NotificationSettingsGroup({ devicePreferences }: {
  devicePreferences: Pick<ReturnType<typeof useDevicePreferences>, 'chatMessages' | 'chatSound'>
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
  const turnOnNotifications = async (state: SystemPermissionState) => {
    setSettingsUnavailable(false)
    try {
      setSettingsUnavailable(!(await changeSystemPermission('notifications', state)))
    } catch {
      setSettingsUnavailable(true)
    } finally {
      await refreshSystemNotificationState()
    }
  }
  const phone = platform.kind === 'capacitor'
  const feedback = useRef<HTMLDivElement>(null)
  // The question sits under the button, often below the edge of a phone.
  useEffect(() => { if (phone && notificationTest) feedback.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [phone, notificationTest])
  const test = () => {
    const silent = platform.androidNotificationSettings ? !devicePreferences.chatSound : undefined
    void sendTestNotification(silent).then(async result => {
      if (silent !== undefined) await androidNotificationProblem.fetch(silent)
      setBannerSeen(null)
      setNotificationTest({ kind: result.kind, silent })
      void refreshSystemNotificationState()
    })
  }
  const foreground = useAppActive()
  const testSilent = notificationTest?.silent
  const reading = useReplica(androidNotificationProblem, testSilent === undefined ? null : [testSilent], { read: foreground })
  const androidProblem = reading.state === 'value' ? reading.value.problem : undefined
  useEffect(() => {
    if (testSilent !== undefined && foreground) void androidNotificationProblem.refresh(testSilent)
  }, [foreground, testSilent])
  const notificationPermission = systemNotificationStates.notifications

  if (platform.kind === 'capacitor' && !platform.capabilities.notifications) return null
  return (
    <SettingsGroup
      title={phone ? undefined : t('settings.general.notifications')}
      data-testid="settings-general-notifications"
      note={t('settings.general.notificationsScope')}
      footer={notificationTest && <div ref={feedback}><NotificationTestFeedback
        problem={androidProblem}
        kind={notificationTest.kind}
        silent={testSilent}
        bannerSeen={bannerSeen}
        onBannerSeen={setBannerSeen}
      /></div>}
    >
      {/* 手机上通知要用到的系统权限只在这一页(owner:「把这几个权限列一起在设置中」),不在「本机控制」重复。 */}
      {phone && <PhoneNotificationRows />}
      {/* 电脑上系统权限的状态与开关入口只在「权限」页(product spec)。owner 2026-09-15:同一个事实只显示一处。
          只有通知没开时才出这一行,点下去和「本机控制」那一行是同一个动作(changeSystemPermission):
          还没问过就弹系统授权框,系统已拒绝才去系统设置。读不到系统状态的宿主上不出现 —— 不知道就不说。 */}
      {!phone && (notificationPermission === 'prompt' || notificationPermission === 'blocked') && androidProblem !== 'app-disabled' && (
        <SettingsRow
          data-testid="settings-notifications-blocked"
          stack
          description={t(notificationPermission === 'prompt' ? 'settings.general.notificationsOff' : 'settings.general.notificationsBlocked')}
          control={(
            <>
              <Button variant="secondary" size="sm" onClick={() => { void turnOnNotifications(notificationPermission) }}>
                {notificationPermission === 'prompt'
                  ? t('settings.general.notificationsTurnOn')
                  : t('devices.deviceActions.openSystemSettings', { ns: 'settings' })}
              </Button>
              {settingsUnavailable && <SettingsNote role="status">
                {t('settings.permissions.settingsUnreachable', { name: t('settings.permissions.notifications') })}
              </SettingsNote>}
            </>
          )}
        />
      )}
      {/* 手机上的提示音在 PhoneNotificationRows 里:系统能让它不响。 */}
      {NOTIFICATION_ROWS.filter(row => !phone || row.key !== 'chatSound').map((row) => (
        <SettingsRow
          key={row.key}
          className={phone ? 'gg-phone-notify-row' : 'gg-phone-general-switch-row'}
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
      {/* @@@5301 自验出口。开关只表达「用户想不想收」,能不能真的弹出来由系统权限说了算。
          Electron 读不到 macOS 的通知授权状态,所以给一个能自己动手验的出口:点一下,看横幅出不出来 ——
          出来了 = 整条链通;没出来 = 卡在系统设置那一层,而不是这几个开关。 */}
      {phone ? <SettingsRow className="gg-phone-notify-row" title={t('settings.general.notificationsTestAction')} aria-label={t('settings.general.notificationsTestAria')} onClick={test} /> : <SettingsRow
        className="gg-phone-settings-test-notification"
        stack
        title={t('settings.general.notificationsTest')}
        control={(
          <Button
            variant="secondary"
            size="sm"
            aria-label={t('settings.general.notificationsTestAria')}
            onClick={test}
          >
            {t('settings.general.notificationsTestAction')}
          </Button>
        )}
      />}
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
        ) : <Unknown className="gg-settings-compact-placeholder h-5 w-8 flex-none rounded-[var(--radius-capsule)]" />}
      />
    </SettingsGroup>
  )
}
