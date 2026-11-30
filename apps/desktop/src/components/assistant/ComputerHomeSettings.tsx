import { cloudComputerEnabled } from '@gugu/core/cloud/optionalServices'
import { useTranslation } from 'react-i18next'
import type { AssistantHomePlace } from '../../lib/assistantHome'
import { SettingsGroup, SettingsPage, SettingsRow } from '../settings/SettingsPrimitives'

/**
 * 它住在人自己的电脑上时的齿轮页(owner 10-16:非会员住自己的电脑,不能保证 24 小时在线,如实说):
 * 它住哪台、那台此刻开没开。没有「叫醒」「醒着多久」「花了多少积分」—— 那是云上那台的事。
 */
export function ComputerHomeGroups({
  home,
  assistantName,
}: {
  home: Extract<AssistantHomePlace, { kind: 'computer' }>
  assistantName: string
}) {
  const { t } = useTranslation('assistant')
  const where = home.thisDevice ? t('home.thisComputer') : home.label ?? t('home.thatComputer')
  return (
    <>
      <SettingsGroup title={t('home.group')}>
        <SettingsRow
          title={t('home.livesAt', { name: assistantName, device: where })}
          description={home.thisDevice || home.online ? t('home.online', { name: assistantName }) : home.known ? t('home.off', { name: assistantName, device: where }) : t('home.gone', { name: assistantName })}
          data-testid="assistant-settings-home"
        />
        {home.hostKind !== 'server' && <SettingsRow title={t('home.alwaysOnTitle')} description={t(cloudComputerEnabled() ? 'home.alwaysOnNote' : 'home.alwaysOnLocalNote')} />}
      </SettingsGroup>
    </>
  )
}

/** 整页版(没有别的组时用)。咕咕的设置页(AssistantSection,画在它 App 的面板上)直接嵌 ComputerHomeGroups。 */
export function ComputerHomeSettings(props: Parameters<typeof ComputerHomeGroups>[0]) {
  return (
    <SettingsPage data-testid="assistant-settings-computer">
      <ComputerHomeGroups {...props} />
    </SettingsPage>
  )
}
