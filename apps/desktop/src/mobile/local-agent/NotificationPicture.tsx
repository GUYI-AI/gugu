import { useTranslation } from 'react-i18next'
import { Check, ChevronRight } from '@/lib/icons'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import type { NotificationStep, PhoneMaker } from './notificationStep'
import './notification-picture.css'

const icon = publicAssetPath('/assets/app/gugu-icon-512.png')

/** The top of a phone, drawn: a message dropping down, the place to look at, or the switch to look for in the system's settings. It moves once and stays. */
export function NotificationPicture({ step, ios, maker }: { step: NotificationStep; ios: boolean; maker: PhoneMaker }) {
  const { t } = useTranslation('settings'), k = (key: string) => t(`devices.phoneActions.notify.${key}`)
  const background = step === 'background' || step === 'changed', settings = step === 'banner' || step === 'blocked' || background
  return (
    <div className="gg-notify-phone" data-step={step} aria-hidden="true">
      <div className="gg-notify-status"><b>9:41</b><i /></div>
      {!settings ? <>
        <div className="gg-notify-lines"><i /><i /><i /></div>
        {/* While the real one is asked about, only its place is drawn: a drawn banner would be taken for it. */}
        {step === 'seen' ? <div className="gg-notify-place" /> : <div className="gg-notify-banner"><img src={icon} alt="" />
          <span><b>{k('sampleName')}</b><small>{k('sampleText')}</small></span><time>{k('sampleTime')}</time></div>}
      </> : <div className="gg-notify-settings" key={background ? 'background' : step}>
        <div className="gg-notify-app"><img src={icon} alt="" /><b>{k('appName')}</b></div>
        {background ? <>
          {maker.id && <div className="gg-notify-row" data-open><span>{k(`maker.${maker.id}.row`)}</span><ChevronRight size={16} /></div>}
          <div className="gg-notify-row" data-look data-kind={maker.id === 'oppo' || maker.id === 'xiaomi' ? 'choice' : maker.id === 'huawei' ? 'off' : undefined}>
            <span>{k(maker.id ? `maker.${maker.id}.choice` : 'backgroundRow')}</span><em /></div>
        </>
          : step === 'banner' && ios ? <div className="gg-notify-styles">{(['lock', 'center', 'banners'] as const).map(name =>
          <span key={name} data-look={name === 'banners' || undefined}><i data-place={name}><u /></i>{k(name)}<em><Check size={12} /></em></span>)}</div>
          : <>
            <div className="gg-notify-row" data-look={step === 'blocked' || undefined}><span>{k('allow')}</span><em /></div>
            <div className="gg-notify-row" data-look={step === 'banner' || undefined}><span>{k('banners')}</span><em /></div>
          </>}
      </div>}
    </div>
  )
}
