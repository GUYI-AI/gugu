import { useTranslation } from 'react-i18next'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import './notification-picture.css'

const icon = publicAssetPath('/assets/app/gugu-icon-512.png')

/** The top of a phone, drawn, with a message dropping down. It moves once and stays. */
export function NotificationPicture() {
  const { t } = useTranslation('settings'), k = (key: string) => t(`devices.phoneActions.notify.${key}`)
  return (
    <div className="gg-notify-phone" aria-hidden="true">
      <div className="gg-notify-status"><b>9:41</b><i /></div>
      <div className="gg-notify-lines"><i /><i /><i /></div>
      <div className="gg-notify-banner"><img src={icon} alt="" />
        <span><b>{k('sampleName')}</b><small>{k('sampleText')}</small></span><time>{k('sampleTime')}</time></div>
    </div>
  )
}
