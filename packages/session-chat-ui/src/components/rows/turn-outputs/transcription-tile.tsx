/** @jsxImportSource solid-js */
import { For, Show } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark } from '@session-chat/components/primitives/icons';
import { useChatTranslator } from '@session-chat/localization';
import type { TranscriptionOutput } from '@session-chat/state/transcription-output';
import * as css from './turn-outputs.css';
import * as paper from './transcription-tile.css';

const lineWidths = [92, 76, 88, 64, 84, 70];

function fileDetail(bytes: number | undefined) {
  if (bytes === undefined) return 'MD';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function TranscriptionTile(props: { output: TranscriptionOutput }) {
  const t = useChatTranslator();
  const commands = useCommands();
  const ready = () => {
    const output = props.output;
    return output.status === 'ready' ? output.file : undefined;
  };
  const open = () => {
    const file = ready();
    if (file) commands().onOpenLink?.(file.href);
  };
  const status = () => {
    switch (props.output.status) {
      case 'running': return t('transcript.transcribing');
      case 'failed': return t('transcript.failed');
      case 'cancelled': return t('transcript.interrupted');
      case 'unavailable': return t('transcript.transcriptionUnavailable');
      case 'ready': return '';
    }
  };

  return (
    <Show when={ready()} fallback={
      <div class={`${css.surface} ${paper.paper}`} data-transcription-state={props.output.status}>
        <Show when={props.output.status === 'running'}>
          <span class={paper.lines} aria-hidden="true">
            <For each={lineWidths}>{(width, index) => (
              <i class={paper.line} style={{ width: `${width}%`, 'animation-delay': `${index() * 140}ms` }} />
            )}</For>
          </span>
          <span class={css.scan} aria-hidden="true" /><span class={css.ring} aria-hidden="true" />
        </Show>
        <span role="status" class={css.pill}>
          <span class={props.output.status === 'running' ? css.pendingLabel : undefined}>{status()}</span>
        </span>
      </div>
    }>{file => (
      <button class={css.surface} data-pane-opener="" data-transcription-state="ready" type="button"
        title={file().filename} aria-label={t('transcript.outputOpenLabel', { name: file().filename })}
        disabled={!commands().onOpenLink} onClick={open}>
        <span class={`${css.document} ${paper.document}`}>
          <span aria-hidden="true"><FileMark name={file().filename} ink size={28} /></span>
          <strong>{file().filename}</strong>
          <small>{fileDetail(file().sizeBytes)}</small>
        </span>
      </button>
    )}</Show>
  );
}
