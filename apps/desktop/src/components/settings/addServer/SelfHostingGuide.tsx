import { useTranslation } from 'react-i18next'
import { openExternalLinkInBrowser } from '@renderer/lib/open-web-link'
import { GUGU_REPO_URL } from '../../../lib/githubStar'
import { InlineAction } from './InlineAction'

export function MissingDownloadSite() {
  const { t } = useTranslation('settings')
  return <>{t('devices.addServer.reasons.noDownloadSite')}{' '}<SelfHostingGuide /></>
}

export function SelfHostingGuide() {
  const { t, i18n } = useTranslation('settings')
  const guide = i18n.language.startsWith('zh') ? 'self-hosting.zh-CN.md' : 'self-hosting.md'
  return (
    <InlineAction testId="add-server-self-hosting-guide" onClick={() => openExternalLinkInBrowser(`${GUGU_REPO_URL}/blob/dev/docs/guides/${guide}#headless-servers`)}>
      {t('devices.addServer.selfHostingGuide')}
    </InlineAction>
  )
}
