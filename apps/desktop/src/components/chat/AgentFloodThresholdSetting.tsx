import { cn } from '@/lib/cn'
import { controlShell, controlShellFocus } from '../ui/variants'
import { messageForUser } from '@/lib/userFacingError';
// @@@5856 Empty inherits the group or product default. A number overrides it.
// Show the effective threshold computed by the same database that enforces it.
// Owner 2026-09-19 made the passive threshold configurable per group, with a topic override. An inherited setting must still see the group's later changes.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useReplica } from '../../lib/replica'
import { groupSettings, writeGroupSettings } from './useGroupChatSettings'
import { Unknown } from '../ui/Unknown'
import { useToast } from '../toastContext'
import { settingsMutedTextStyle, settingsRowStyle, settingsRowSubtitleStyle, settingsRowLabelStyle } from './groupSettingsStyles'
import { parseAgentFloodThresholdDraft } from './agentFloodThresholdModels'

export function AgentFloodThresholdSetting({
  chatId,
  inherits,
  onSaved,
  revision = 0,
}: {
  chatId: string
  /** 这条线上面还有一条线可跟(话题有,群没有)——只影响那句说明的措辞。 */
  inherits: boolean
  onSaved?: () => void
  revision?: number
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  // The group's settings reading the chat already holds (❌ a read of its own): `revision` asks for a fresh one.
  const reading = useReplica(groupSettings, [chatId])
  const seenRevision = useRef(revision)
  useEffect(() => {
    if (seenRevision.current === revision) return
    seenRevision.current = revision
    void groupSettings.refresh(chatId)
  }, [chatId, revision])
  const settings = reading.state === 'value' ? reading.value : null
  // ❌ 不静默:读不到就说读不到,失败本身也留在日志里。
  const failed = reading.state === 'error' ? messageForUser(reading.error) : ''
  const editable = settings?.can_manage === true
  const value = settings ? settings.agent_flood_threshold : null
  // null means no local edit; an empty string is the explicit inheritance draft.
  const [draft, setDraft] = useState<string | null>(null)
  const shownValue = draft ?? (value === null ? '' : String(value))

  const commit = useCallback(() => {
    if (!editable || saving.current) return
    const next = parseAgentFloodThresholdDraft(shownValue)
    // 收不下的输入就还原成上一个有效值 —— ❌ 不弹错、也 ❌ 不把半截输入存进去。
    if (next === undefined || next === value) { setDraft(null); return }
    saving.current = true
    setBusy(true)
    // The group's write rules (a read begun before this acknowledgement does not replace the saved value); the effective
    // value comes back with it (once a line has its own number it no longer follows the line above).
    writeGroupSettings(chatId, { agent_flood_threshold: next })
      .then(() => { setDraft(null); onSaved?.() })
      .catch((error: unknown) => {
        setDraft(null)
        toast(t('group.settings.agentFloodSaveFailed'), 'error', messageForUser(error))
      })
      .finally(() => { saving.current = false; setBusy(false) })
  }, [chatId, shownValue, value, editable, onSaved, toast, t])

  if (failed) return <p role="alert">{failed}</p>
  // Not read yet: the row's place is kept (❌ inserted later, pushing the rows below down).
  if (!settings) return <div style={settingsRowStyle} data-testid="agent-flood-threshold-row"><div><div style={settingsRowLabelStyle}>{t('group.settings.agentFloodThreshold')}</div><div style={settingsRowSubtitleStyle}><Unknown className="w-40" /></div></div></div>
  const effective = settings.agent_flood_threshold_effective
  // Read, and the server has no effective value: no row, ❌ a default number that looks normal.
  if (effective === null) return null

  return (
    <div style={settingsRowStyle} data-testid="agent-flood-threshold-row" data-agent-flood-effective={effective}>
      <div>
        <div style={settingsRowLabelStyle}>{t('group.settings.agentFloodThreshold')}</div>
        <div style={settingsRowSubtitleStyle}>
          {inherits
            ? t('group.settings.agentFloodThresholdInheritHint', { count: effective })
            : t('group.settings.agentFloodThresholdDefaultHint', { count: effective })}
        </div>
      </div>
      {editable ? (
        <input
          type="number"
          min={1}
          disabled={busy}
          inputMode="numeric"
          aria-label={t('group.settings.agentFloodThresholdAria')}
          data-testid="agent-flood-threshold-input"
          placeholder={String(effective)}
          value={shownValue}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
          className={cn('gg-room-number w-16 text-right', controlShell, controlShellFocus)}
        />
      ) : (
        <span style={settingsMutedTextStyle}>{effective}</span>
      )}
    </div>
  )
}
