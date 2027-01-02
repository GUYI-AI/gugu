// 唤醒等待屏下面那一段:走到哪一步(只照管家和设备说的,❌ 进度条)和一句提示。桌面与手机同一个。
import { useTranslation } from 'react-i18next'
import { CLOUD_WAKE_STEPS, cloudWakeStep } from '@gugu/core/cloud/cloudComputer'
import { StepList } from '@/components/ui/StepList'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/devices/cloudComputer'
import '@/i18n/registerCloudComputersCatalog'

export function CloudWakeSteps({ deviceId }: { deviceId: string }) {
  const { t } = useTranslation('cloudComputers')
  const snapshot = cloudSnapshotOf(useCloudComputer())
  // 还没读到这台的管家状态:没有依据说走到哪一步,只给提示。
  const at = snapshot?.deviceId === deviceId ? CLOUD_WAKE_STEPS.indexOf(cloudWakeStep(snapshot)) : null
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-2" data-testid="cloud-wake-steps">
      {at !== null && <StepList steps={CLOUD_WAKE_STEPS.map((id, index) => ({
        id, label: t(`wake.${id}`), status: index < at ? 'done' : index === at ? 'running' : 'pending',
      }))} />}
      <p className="m-0 text-center text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('wake.tip')}</p>
    </div>
  )
}
