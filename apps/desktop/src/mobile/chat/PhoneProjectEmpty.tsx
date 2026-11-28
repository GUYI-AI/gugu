import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { PhoneMessagesEmpty } from './PhoneMessagesEmpty'
import { requestGroupAgentCreation } from '@/lib/uiEvents'
import { usePhoneChatDirectories } from './phoneTaskFolders'

/** 还没有消息、我的 agent 在这里有工作目录的群:空页上给一个派任务的入口(新建框里挑文件夹)。 */
export function PhoneProjectEmpty({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const directories = usePhoneChatDirectories(chatId)
  if (directories.length === 0) return <PhoneMessagesEmpty />
  return <div data-testid="phone-project-empty">
    <PhoneMessagesEmpty action={<Button variant="secondary" size="sm" onClick={() => requestGroupAgentCreation(chatId)}>{t('chatList.createAgent')}</Button>} />
  </div>
}
