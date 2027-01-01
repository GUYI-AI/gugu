import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Smile } from '@/lib/icons'
import { Popover } from '../ui/Popover'
import { IconButton } from '../ui/IconButton'

/** The same primitive is used for attachment and microphone in this toolbar. */
export function ComposerToolbarButton(props: ComponentProps<typeof IconButton>) {
  return <IconButton shape="pill" size="md" {...props} />
}

/**
 * 输入框左边的附件钮。
 * @@@ui-ruler 附件钮 = ui/IconButton(药丸档)。原来是 GHOST_BTN 内联 30×30 + `.composer-gh` 手写 hover
 * + mobile 三元改 44 —— 三态与触控档都归原语,`--icon-md` 出图标尺寸,不再传 width/height。
 */
export function ComposerAttachButton({
  disabled,
  onPickFile,
}: {
  disabled?: boolean
  onPickFile: () => void
}) {
  const { t } = useTranslation('messaging')
  return (
    <ComposerToolbarButton title={t('composer.file')} aria-label={t('composer.file')} disabled={disabled} onClick={onPickFile}>
      <Plus />
    </ComposerToolbarButton>
  )
}

export function ComposerExpressionTrigger({ disabled, triggerRef }: {
  disabled?: boolean
  triggerRef?: ComponentProps<typeof Popover.Trigger>['ref']
}) {
  const { t } = useTranslation('messaging')
  return <Popover.Trigger ref={triggerRef} disabled={disabled} render={
    <ComposerToolbarButton className="gg-composer-expressions" title={t('composerExpressions.title')}
      aria-label={t('composerExpressions.title')} data-testid="chat-composer-expressions"><Smile /></ComposerToolbarButton>
  } />
}
