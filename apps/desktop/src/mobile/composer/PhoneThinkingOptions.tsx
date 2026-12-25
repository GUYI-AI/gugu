import { useTranslation } from 'react-i18next'
import type { ChatComposerProps } from '@gugu/session-ui/react/components'
import { Button } from '@/components/ui/Button'
import { Switch } from '@/components/ui/Switch'
import { ChevronRight } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { PhoneComposerChoice } from './PhoneComposerChoice'
import './PhoneThinkingOptions.css'

type Props = Pick<ChatComposerProps, 'effortOptions' | 'selectedEffort' | 'defaultEffort' | 'onEffortChange' | 'fastMode' | 'onFastModeChange'> & { disabled?: boolean; fastModePending?: boolean; onOpenEffort?: () => void }

/** The root shows a summary; the child page keeps native reasoning IDs and capability-backed Fast. */
export function PhoneThinkingOptions({ effortOptions, selectedEffort, defaultEffort, onEffortChange,
  fastMode, onFastModeChange, fastModePending, disabled, onOpenEffort }: Props) {
  const { t } = useTranslation('mobileCreateControls')
  const { t: tm } = useTranslation('main')
  const items = Object.entries(effortOptions ?? {}).filter(([id]) => id.toLowerCase() !== 'default')
  const effective = items.some(([id]) => id === selectedEffort) ? selectedEffort
    : items.some(([id]) => id === defaultEffort) ? defaultEffort : undefined
  if (!items.length && fastMode === undefined) return null
  const fastLabel = fastMode === undefined ? undefined : translateSessionMessage('composer.fastModeLabel')
  return <div data-testid="phone-thinking-options">
    {items.length > 0 && onOpenEffort ? <Button variant="ghost" className="gg-phone-composer-choice"
      data-testid="agent-watch-create-options-drill" data-dimension="effort" disabled={disabled} onClick={onOpenEffort}>
      <span>{t('effort')}</span><span className="gg-phone-composer-choice-description gg-phone-composer-summary-value">
        {effective ? effortOptions?.[effective]?.name : tm('agentWatch.create.modelDefault')}
      </span><ChevronRight />
    </Button> : items.length > 0 && <div role="radiogroup" aria-label={t('effort')}>
      {items.map(([id, option]) => <PhoneComposerChoice key={id} id={id} dimension="effort" name={option.name} description={option.description}
        selected={id === effective} disabled={disabled || option.disabled || !onEffortChange} disabledReason={option.disabledReason}
        onClick={() => { if (id !== effective) onEffortChange?.(id) }} />)}
    </div>}
    {fastMode !== undefined && <div className="gg-phone-composer-choice gg-phone-thinking-fast" data-testid="phone-fast-option">
      <span className="gg-phone-composer-choice-body">{fastLabel}</span>
      {fastModePending && <span className="gg-phone-thinking-fast-status" role="status">
        <LoadingIndicator size="inline" />{t('switchingFast')}
      </span>}
      <Switch aria-label={fastLabel} aria-busy={fastModePending || undefined} data-phone-fast="" checked={fastMode}
        disabled={disabled || fastModePending || !onFastModeChange}
        onCheckedChange={value => onFastModeChange?.(value)} />
    </div>}
  </div>
}
