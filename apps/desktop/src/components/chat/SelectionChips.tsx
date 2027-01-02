import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { X } from '@/lib/icons'
import { useTranslation } from 'react-i18next'
import { revealQuote, type Passage } from './quoteMarks'

export function SelectionChips<T extends Passage>({ items, remove, reveal }: {
  items: readonly T[]
  remove?: (item: T) => void
  reveal?: (item: T) => void
}) {
  const { t } = useTranslation('messaging')
  return <NumberedChips items={items} remove={remove}
    locate={reveal && ((item, button) => revealQuote(button, item.id, () => reveal(item)))}
    showLabel={n => `${t('message.showQuoted')} ${n}`} removeLabel={n => `${t('composer.cancelQuote')} ${n}`} />
}

export function NumberedChips<T extends Passage>({ items, remove, locate, showLabel, removeLabel }: {
  items: readonly T[]
  remove?: (item: T) => void
  locate?: (item: T, button: HTMLButtonElement) => void
  showLabel: (number: number) => string
  removeLabel: (number: number) => string
}) {
  return <div className="gg-quote-chips">
    {items.map((item, i) => {
      const number = item.number ?? i + 1
      const words = <><span className="gg-quote-number">{number}</span><span className="truncate">{item.text}</span></>;
      const title = `${item.sender} · ${item.text}`;
      return <div className="gg-quote-chip" key={item.id} title={title}>
        {remove && locate ? <Button variant="ghost" size="sm" id={'quote-chip-' + item.id} className="gg-quote-locate"
          aria-label={`${showLabel(number)} · ${item.text}`}
          onClick={event => locate(item, event.currentTarget)}>{words}</Button>
          : <span className="gg-quote-locate">{words}</span>}
        {remove && <IconButton size="sm" className="gg-quote-remove" aria-label={removeLabel(number)}
          onClick={() => remove(item)}><X /></IconButton>}
      </div>;
    })}
  </div>;
}
