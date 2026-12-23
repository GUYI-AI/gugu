/** @jsxImportSource solid-js */
import { stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility';
import { onCleanup, onMount } from 'solid-js';
import type { OpenedOutputLook } from '@session-chat/state/opened-outputs';
import * as css from './first-screen-wait.css';

const outlineOf = (look: OpenedOutputLook) => {
  if (look.kind === 'image') return css.outlines.image;
  if (look.extension === 'PPTX') return css.outlines.slides;
  if (look.extension === 'XLSX') return css.outlines.sheet;
  return look.extension === 'DOCX' || look.extension === 'PDF' ? css.outlines.text : css.outlines.page;
};

/** While a card's picture is being made: the outline of such a first screen, and one light over all the cards of a row. */
export function FirstScreenWait(props: { look: OpenedOutputLook; index: number }) {
  let light!: HTMLSpanElement;
  onMount(() => onCleanup(stopAnimationsOffscreen(light)));
  const beat = (Math.min(props.index, 4) * 120 - performance.now()) % css.BEAT;
  return (
    <span class={`${css.wait} ${outlineOf(props.look)}`} data-slot="output-wait" aria-hidden="true">
      <span ref={light} class={css.light} style={{ '--wait-beat': `${beat}ms` }} />
    </span>
  );
}
