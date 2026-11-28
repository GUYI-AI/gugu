import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { Folder } from '../../lib/icons'
import { Button } from '../ui/Button'
import { appState } from '../../session/renderer/lib/stores/app-state'
import { placeKey, recentPlaces, requestNewTaskPlace } from '../../session/renderer/features/sessions/task-places'
import { basenameFromAnyPath } from '@shared/path-name'
import { revealSessionpage } from '../../hooks/useSessionpageReveal'
import { AssistantEmpty, AssistantRow, AssistantSection, PageHead } from '../../session/renderer/features/assistant/assistant-ui-parts'

/** The folders my tasks ran in lately (task-places recentPlaces); one opens a new task there. Desktop only: the phone runs no tasks. */
export const AssistantProjectsLibrary = observer(function AssistantProjectsLibrary({ askInChat }: { askInChat?: (text: string) => void }) {
  const { t } = useTranslation('assistant')
  const places = recentPlaces(new Set())
  return <div className="ta-page" data-testid="assistant-library-page-workspace">
    <PageHead title={t('library.workspace')} />
    {places.length ? <AssistantSection>{places.map(place => <AssistantRow key={placeKey(place)} leading={<Folder />}
      title={basenameFromAnyPath(place.path) || place.path} detail={place.path}
      testId={`assistant-project-${place.projectId}`} onClick={() => {
        requestNewTaskPlace(place)
        appState.navigation.navigate('new-session')
        revealSessionpage()
      }} />)}</AssistantSection> : <AssistantEmpty action={askInChat && <Button onClick={() => askInChat(t('library.projectOrganizePrompt'))}>{t('library.organize')}</Button>}>{t('library.noGuguProjects')}</AssistantEmpty>}
  </div>
})
