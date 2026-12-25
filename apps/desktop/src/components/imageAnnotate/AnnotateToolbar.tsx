import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Crop, Hash, Mosaic, PenLine, Square, TextCursorInput, Undo2 } from '@/lib/icons'
import { IconButton } from '../ui/IconButton'
import type { AnnotateColor, AnnotateTool } from './annotateModel'
import type { useAnnotateCanvas } from './useAnnotateCanvas'

const tools = [
  ['rect', 'R', Square], ['arrow', 'A', ArrowUpRight], ['marker', 'N', Hash], ['pen', 'P', PenLine],
  ['text', 'T', TextCursorInput], ['mosaic', 'M', Mosaic], ['crop', 'C', Crop],
] as const
export function AnnotateToolbar({ editor }: { editor: ReturnType<typeof useAnnotateCanvas> }) {
  const { t } = useTranslation('main', { keyPrefix: 'imageAnnotate' })
  return <div className="ia-toolbar" aria-label={t('tools')}>
    <div className="ia-tools" role="toolbar" aria-label={t('tools')}>
      {tools.map(([tool, key, Icon]) => <IconButton key={tool} aria-label={t(tool)} title={`${t(tool)} (${key})`} aria-pressed={editor.tool === tool}
        onClick={() => editor.chooseTool(tool as AnnotateTool)}><Icon /></IconButton>)}
    </div>
    <span className="ia-divider" />
    <div className="ia-style-tools">
      <div className="ia-colors" role="group" aria-label={t('color')}>
        {(['danger', 'warn', 'live', 'ok', 'white'] as AnnotateColor[]).map(color => <IconButton key={color} aria-label={t(`colors.${color}`)} aria-pressed={editor.color === color}
          onClick={() => editor.setStyle({ color })}><span className="ia-color" data-swatch={color} /></IconButton>)}
      </div>
      <span className="ia-divider" />
      <div className="ia-widths" role="group" aria-label={t('lineWidth')}>
        {[3, 5, 8].map(width => <IconButton key={width} aria-label={`${t('lineWidth')} ${width}`} aria-pressed={editor.lineWidth === width}
          onClick={() => editor.setStyle({ lineWidth: width })}><span className="ia-width" data-width={width} /></IconButton>)}
      </div>
      <span className="ia-divider" />
      <IconButton aria-label={t('undo')} title={`${t('undo')} (⌘Z)`} disabled={!editor.history.past.length} onClick={editor.undoEdit}><Undo2 /></IconButton>
      <IconButton aria-label={t('redo')} title={`${t('redo')} (⇧⌘Z)`} disabled={!editor.history.future.length} onClick={editor.redoEdit}><Undo2 className="ia-redo-icon" /></IconButton>
    </div>
  </div>
}
