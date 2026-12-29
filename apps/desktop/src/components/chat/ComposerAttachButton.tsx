import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Paperclip } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'

/** The same primitive is used for attachment and microphone in this toolbar. */
export function ComposerToolbarButton(props: ComponentProps<typeof IconButton>) {
  return <IconButton shape="pill" size="md" {...props} />
}

/**
 * 输入框左边的附件钮。
 * @@@ui-ruler 附件钮 = ui/IconButton(药丸档)。原来是 GHOST_BTN 内联 30×30 + `.composer-gh` 手写 hover
 * + mobile 三元改 44 —— 三态与触控档都归原语,`--icon-md` 出图标尺寸,不再传 width/height。
 * 图标改 @/lib/icons 的 Solar Paperclip:与原来手写的那条 path 逐字节相同,字形不变。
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
      <Paperclip />
    </ComposerToolbarButton>
  )
}
