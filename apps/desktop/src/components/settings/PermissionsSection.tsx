import { useState } from 'react'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import type { SystemPermission, SystemPermissionState } from '../../platform/types'
import {
  SYSTEM_PERMISSION_ROWS,
  changeSystemPermission,
  systemPermissionRows,
  useSystemPermissionStates,
} from '../../lib/systemPermissions'
import { Bell, Image, File, Gauge, Mic, ChevronRight } from '@/lib/icons'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from './SettingsPrimitives'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { PhonePermissionsList } from '@/mobile/phone-device/PhonePermissionsList'
import { ThisDeviceActions } from './DeviceActionsPage'
import { IOSCalendarPermissionsPage } from '@/mobile/ios-calendar/IOSCalendarPermissionsPage'

/**
 * 「我的 → 权限」(product spec)。
 *
 * 一行 = 一项系统权限:标题 + 系统当下的真实状态 + 一句「用来……」,整行可点。
 * 状态每次进来、每次回到前台都重新问系统(useSystemPermissionStates);点下去能弹框就弹,
 * 不能就直达系统里咕咕的对应设置页,连设置页都跳不过去就说清去哪改 —— ❌ 点了没反应。
 * 桌面与手机是同一页;列哪几行由 `platform.systemPermissions` 决定。桌面上这一页同时管本机任务能做的事
 * (ThisDeviceActions,跨平台),系统权限只是其中一组:没有系统权限的宿主(Linux)只少这一组,页面照常。
 */

const STATE_KEYS: Record<SystemPermissionState, string> = {
  granted: 'settings.permissions.on',
  prompt: 'settings.permissions.offPrompt',
  blocked: 'settings.permissions.offBlocked',
  unreadable: 'settings.permissions.unknown',
}

function labelKeyOf(permission: SystemPermission): string {
  const row = SYSTEM_PERMISSION_ROWS.find((candidate) => candidate.permission === permission)
  if (!row) throw new Error(`no permissions row for ${permission}`)
  return row.labelKey
}

export function PermissionsSection() {
  if (platform.capabilities.calendarSettings) return <IOSPermissionsSection />
  return platform.kind === 'capacitor' ? <PhonePermissionsSection /> : <SystemPermissionsSection />
}

/** iOS: 系统权限(通知)在上,日历在下 —— 「通知」的提示文案指的就是这一行。 */
function IOSPermissionsSection() {
  const { user } = useAuth()
  return <SettingsPage data-testid="settings-permissions">
    <SystemPermissionsGroup icons={false} />
    <IOSCalendarPermissionsPage ownerId={user?.id ?? null} />
  </SettingsPage>
}

function PhonePermissionsSection() {
  const { user } = useAuth()
  return <SettingsPage data-testid="settings-permissions">{user && <PhonePermissionsList ownerId={user.id} />}</SettingsPage>
}

function SystemPermissionsSection() {
  const { t } = useTranslation('main')
  const systemPermissions = systemPermissionRows().length > 0 && <SystemPermissionsGroup icons />
  return platform.kind === 'electron'
    ? <div data-testid="settings-permissions"><ThisDeviceActions bare managePermissions backLabel={t('settings.nav.permissions')}>{systemPermissions}</ThisDeviceActions></div>
    : <SettingsPage data-testid="settings-permissions">{systemPermissions}</SettingsPage>
}

/** `icons` follows the page's other rows: desktop task grants carry icons, the iOS calendar row does not. */
function SystemPermissionsGroup({ icons }: { icons: boolean }) {
  const { t } = useTranslation('main')
  const rows = systemPermissionRows()
  const { states, refresh, failed } = useSystemPermissionStates(rows.map((row) => row.permission))
  const [pending, setPending] = useState<SystemPermission | null>(null)
  const [unreachable, setUnreachable] = useState<SystemPermission | null>(null)

  const act = async (permission: SystemPermission, state: SystemPermissionState) => {
    setPending(permission)
    setUnreachable(null)
    try {
      if (!(await changeSystemPermission(permission, state))) {
        setUnreachable(permission)
      }
    } catch {
      // 弹框或跳转本身失败(个别厂商没有那一页):下一步只剩用户自己去系统设置,照实指路。
      setUnreachable(permission)
    } finally {
      setPending(null)
      await refresh()
    }
  }

  if (rows.length === 0) return null
  return (
    <SettingsGroup
      footer={(
        <>
          {unreachable !== null && (
            <SettingsNote role="status">
              {t('settings.permissions.settingsUnreachable', { name: t(labelKeyOf(unreachable)) })}
            </SettingsNote>
          )}
          {failed && <SettingsNote role="alert">{t('settings.permissions.readFailed')}</SettingsNote>}
        </>
      )}
    >
      {rows.map((row) => {
        const state = states[row.permission]
        return (
          <SettingsRow
            key={row.permission}
            aria-disabled={state === undefined || pending !== null}
            data-testid={`settings-permission-${row.permission}`}
            data-permission-state={state}
            leading={icons ? (() => { const Icon = { notifications: Bell, camera: Image, microphone: Mic, fileAccess: File, batteryOptimization: Gauge }[row.permission]; return <span className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)] bg-foreground/[0.06]"><Icon size={16} /></span> })() : undefined}
            title={t(row.labelKey)}
            description={t(row.purposeKey)}
            // 与「我的」入口列表同一种行尾:状态 + ›,整行可点。
            control={(
              <>
                {state !== undefined ? <span className="gg-settings-row-value">{t(STATE_KEYS[state])}</span> : !failed && <Unknown className="w-12" />}
                <ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />
              </>
            )}
            onClick={() => {
              if (state === undefined || pending !== null) return
              void act(row.permission, state)
            }}
          />
        )
      })}
    </SettingsGroup>
  )
}
