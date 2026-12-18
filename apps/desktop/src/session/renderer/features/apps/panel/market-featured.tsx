import { useEffect, useRef, useState } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { localizedManifestText } from '@shared/extensions/catalog';
import { FEATURED_COUNT, type MarketListItem } from '@shared/extensions/market';
import { MarketAppIcon } from './market-app-icon';
import { MarketShellSlot } from './market-rail';

export function MarketFeatured({ items, onOpen }: {
  items: readonly MarketListItem[];
  onOpen: (item: MarketListItem) => void;
}) {
  return <MarketShellSlot slot="featured"><Slides items={items} onOpen={onOpen} /></MarketShellSlot>;
}

function Slides({ items, onOpen }: {
  items: readonly MarketListItem[];
  onOpen: (item: MarketListItem) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const root = useRef<HTMLElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const picks = items.filter(item => !item.cloud.firstRun).slice(0, FEATURED_COUNT);
  const count = picks.length;
  const current = picks[index] ?? picks[0];

  useEffect(() => {
    const node = root.current;
    const doc = node?.ownerDocument;
    const view = doc?.defaultView;
    if (!node || !doc || !view || count < 2 || paused) return;
    const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    let timer: number | undefined;
    const update = () => {
      view.clearInterval(timer);
      if (visible && !motion.matches && !doc.hidden && doc.hasFocus()) {
        timer = view.setInterval(() => setIndex(i => (i + 1) % count), 5000);
      }
    };
    const observer = new view.IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      update();
    });
    observer.observe(node);
    motion.addEventListener('change', update);
    doc.addEventListener('visibilitychange', update);
    view.addEventListener('focus', update);
    view.addEventListener('blur', update);
    return () => {
      view.clearInterval(timer);
      observer.disconnect();
      motion.removeEventListener('change', update);
      doc.removeEventListener('visibilitychange', update);
      view.removeEventListener('focus', update);
      view.removeEventListener('blur', update);
    };
  }, [count, paused]);

  if (!current) return null;
  const { name, subtitle } = localizedManifestText(current.manifest, locale);
  const icons = [current, ...items.filter(item => item !== current && item.cloud.iconUrl).slice(0, 5)];
  return (
    <section className="mk-featured" ref={root} aria-label={translate('apps.recommended')}
      onPointerEnter={() => setPaused(true)} onPointerLeave={e => setPaused(e.currentTarget.matches(':focus-within'))}
      onFocus={() => setPaused(true)} onBlur={e => setPaused(e.currentTarget.matches(':hover'))}>
      <div className="mk-featured-art" aria-hidden data-slide={picks.indexOf(current)}>
        {icons.map(({ manifest, cloud }) => (
          <MarketAppIcon key={manifest.id} name={localizedManifestText(manifest, locale).name} iconUrl={cloud.iconUrl} />
        ))}
      </div>
      <div className="mk-featured-copy">
        <span className="mk-market-sub">{translate('apps.recommended')}</span>
        <h3 className="truncate" title={name}>{name}</h3>
        <p className="line-clamp-2" title={subtitle}>{subtitle}</p>
        <div className="flex items-center justify-between">
          <Button type="button" size="sm" onClick={() => onOpen(current)} data-testid="market-featured-open">
            {translate('apps.viewDetails')}
          </Button>
          {count > 1 && <div className="mk-featured-pages">
            {picks.map(item => (
              <button type="button" key={item.manifest.id} aria-pressed={item === current}
                aria-label={localizedManifestText(item.manifest, locale).name} onClick={() => setIndex(picks.indexOf(item))} />
            ))}
          </div>}
        </div>
      </div>
    </section>
  );
}
