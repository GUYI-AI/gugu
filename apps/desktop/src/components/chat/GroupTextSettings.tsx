import { useTranslation } from 'react-i18next'
import type { CSSProperties, ReactNode } from 'react'
import { Button } from '../ui/Button'
import { settingsReadOnlyBoxStyle, settingsTextareaStyle } from './groupSettingsStyles'
import type { GroupChatSettingsState } from './useGroupChatSettings'

export function GroupTextSettings({
  page, settings, subHead, viewerIsManager, saveTextPage, bodyStyle, draft, setDraft, errorLine,
}: {
  page: 'rules' | 'description'
  settings: GroupChatSettingsState['settings']
  subHead: (title: ReactNode, action?: ReactNode) => ReactNode
  viewerIsManager: boolean
  saveTextPage: () => Promise<void>
  bodyStyle: CSSProperties
  draft: string
  setDraft: (value: string) => void
  errorLine: ReactNode
}) {
  const { t } = useTranslation('messaging')
  const isRules = page === 'rules'
  const saved = isRules ? settings?.group_prompt : settings?.description
  return (
    <>
      {subHead(isRules ? t('group.settings.rules') : t('group.settings.description'),
        viewerIsManager ? <Button variant="primary" size="sm" onClick={() => { void saveTextPage() }}>{t('common.done')}</Button> : undefined)}
      <div style={bodyStyle}>
        {viewerIsManager ? (
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={isRules ? t('group.settings.rulesPlaceholder') : t('group.settings.descriptionPlaceholder')}
            aria-label={isRules ? t('group.settings.rules') : t('group.settings.description')}
            style={settingsTextareaStyle}
          />
        ) : (
          <div style={settingsReadOnlyBoxStyle}>
            {saved || (isRules ? t('group.settings.rulesUnset') : t('group.settings.descriptionUnset'))}
          </div>
        )}
        {errorLine}
      </div>
    </>
  )
}
