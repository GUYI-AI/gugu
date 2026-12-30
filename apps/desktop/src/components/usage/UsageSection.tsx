import { useCapability } from '../../lib/installationCapabilities'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../store/auth'
import { useMobileShell } from '../../hooks/useMobileShell'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { RANGE_PRESETS, rangeFor, type RangePreset } from '../../lib/usage/derive'
import { useCreditData } from './useUsageData'
import { UsageCredits } from './UsageCredits'
import { ActivitySection } from './ActivitySection'
import { ResourceUsage } from './ResourceUsage'
import { edition } from '@gugu/edition/renderer'
import './usage.css'

/**
 * #986:用量共用一套时间段。积分按账户算,设备筛选只属于下面的活跃区块。
 * 资源看当前值，不受时间段影响。受管账号的资源和积分由 edition 一起画。
 */
export function UsageSection() {
  const { t } = useTranslation('settings')
  const managed = edition.account.useManaged()
  const billing = useCapability('billing')
  const mobile = useMobileShell()
  const [preset, setPreset] = useState<RangePreset>('30d')
  return (
    <div className="gg-usage" data-testid="usage-section">
      <div className="gg-usage">
        {!managed && <ResourceUsage overview />}
        <div className="gg-usage-toolbar">
          <SegmentedTabs
            ariaLabel={t('usage.range')}
            value={preset}
            onChange={setPreset}
            items={RANGE_PRESETS.map((p) => ({ value: p, label: t(`usage.ranges.${p}`), testId: `usage-range-${p}` }))}
          />
        </div>
      </div>
      <ActivitySection preset={preset} />
      {billing && (managed ? !mobile && <edition.usage.Credits /> : <ConfiguredCreditUsage preset={preset} />)}
    </div>
  )
}

function ConfiguredCreditUsage({ preset }: { preset: RangePreset }) {
  const { user } = useAuth()
  const data = useCreditData(user?.id ?? null)
  const { current } = useMemo(() => rangeFor(preset, data.today), [preset, data.today])
  return <UsageCredits credits={data.credits} range={current} />
}
