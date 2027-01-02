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
  return <div className="gg-quote-chips">
    {items.map((item, i) => {
      const words = <><span className="gg-quote-number">{i + 1}</span><span className="truncate">{item.text}</span></>;
      const title = `${item.sender} · ${item.text}`;
      return <div className="gg-quote-chip" key={item.id} title={title}>
        {remove && reveal ? <Button variant="ghost" size="sm" id={'quote-chip-' + item.id} className="gg-quote-locate"
          aria-label={`${t('message.showQuoted')} ${i + 1} · ${item.text}`}
          onClick={event => revealQuote(event.currentTarget, item.id, () => reveal(item))}>{words}</Button>
          : <span className="gg-quote-locate">{words}</span>}
        {remove && <IconButton size="sm" className="gg-quote-remove" aria-label={`${t('composer.cancelQuote')} ${i + 1}`}
          onClick={() => remove(item)}><X /></IconButton>}
      </div>;
    })}
  </div>;
}
