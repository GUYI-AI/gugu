/** @jsxImportSource solid-js */
import type { JSX } from 'solid-js';
import * as css from './turn-outputs.css';

export function PendingOutput(props: { label: string; class?: string; children?: JSX.Element }) {
  return (
    <span class={props.class ? `${css.pending} ${props.class}` : css.pending} data-slot="output-pending">
      <span class={css.glow} aria-hidden="true" />
      {props.children}
      <span class={css.pendingScan} aria-hidden="true" />
      <span class={css.ring} aria-hidden="true" />
      <span role="status" class={css.pendingLabel}>{props.label}</span>
    </span>
  );
}
