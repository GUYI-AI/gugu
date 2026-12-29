import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { MarketShellSlot } from './market-rail';

export type FeaturedItem = { id: string; name: string; subtitle: string; coverUrl?: string; icon: ReactNode; onOpen: () => void };

/** The market's top card: `picks` turn one at a time, with the pictures of a few `others` around the one shown. */
export function MarketFeatured(props: { picks: readonly FeaturedItem[]; others: readonly FeaturedItem[] }) {
  return <MarketShellSlot slot="featured"><Slides {...props} /></MarketShellSlot>;
}

function Slides({ picks, others }: { picks: readonly FeaturedItem[]; others: readonly FeaturedItem[] }) {
  const { translate } = useSessionMessages();
  const root = useRef<HTMLElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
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
  const { name, subtitle } = current;
  const icons = [current, ...[...picks, ...others].filter(item => item !== current).slice(0, 5)];
  return (
    <section className="mk-featured" ref={root} aria-label={translate('apps.recommended')}
      onPointerEnter={() => setPaused(true)} onPointerLeave={e => setPaused(e.currentTarget.matches(':focus-within'))}
      onFocus={() => setPaused(true)} onBlur={e => setPaused(e.currentTarget.matches(':hover'))}>
      <div className="mk-featured-art" aria-hidden={current.coverUrl ? undefined : true} data-slide={picks.indexOf(current)}>
        {current.coverUrl
          ? <Button type="button" variant="ghost" className="mk-featured-cover" onClick={current.onOpen} aria-label={name}>
              <img src={current.coverUrl} alt="" decoding="async" />
            </Button>
          : icons.map(({ id, icon }) => <Fragment key={id}>{icon}</Fragment>)}
      </div>
      <div className="mk-featured-copy">
        <span className="mk-market-sub">{translate('apps.recommended')}</span>
        <h3 className="truncate" title={name}>{name}</h3>
        <p className="line-clamp-2" title={subtitle}>{subtitle}</p>
        <div className="flex items-center justify-between">
          <Button type="button" size="sm" onClick={current.onOpen} data-testid="market-featured-open">
            {translate('apps.viewDetails')}
          </Button>
          {count > 1 && <div className="mk-featured-pages">
            {picks.map(item => (
              <button type="button" key={item.id} aria-pressed={item === current}
                aria-label={item.name} onClick={() => setIndex(picks.indexOf(item))} />
            ))}
          </div>}
        </div>
      </div>
    </section>
  );
}
