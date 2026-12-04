/** @jsxImportSource solid-js */
import { createEffect, createResource, createSignal, onCleanup, Show } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { useChatTranslator } from '@session-chat/localization';
import type { VideoOutput } from '@session-chat/state/video-output';
import * as css from './turn-outputs.css';
import { PendingOutput } from './pending-output';

const statusKey = {
  queued: 'transcript.outputVideoQueued',
  running: 'transcript.outputGeneratingVideo',
  failed: 'transcript.failed',
  cancelled: 'transcript.interrupted',
  unavailable: 'transcript.outputVideoUnavailable',
} as const;

function timecode(seconds: number | undefined) {
  if (seconds === undefined) return;
  const total = Math.max(1, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function VideoTile(props: { output: VideoOutput; animate: boolean }) {
  const t = useChatTranslator();
  const commands = useCommands();
  const [poster] = createResource(() => props.output.poster, async (id) => {
    try {
      const url = await commands().resolveAttachment?.({ id, name: '' });
      return { id, url };
    } catch {
      return undefined;
    }
  });
  const posterUrl = () => {
    const loaded = poster();
    return loaded?.id === props.output.poster ? loaded?.url : undefined;
  };
  const pending = () => props.output.status === 'running' || props.output.status === 'queued';
  const open = (href: string) => commands().onOpenLink?.(href);
  const ready = () => props.output.status === 'ready' ? props.output.file : undefined;
  // The cover is the video's own first frame (design 12-03), read in ranges from where the video plays.
  const [cover, setCover] = createSignal<string>();
  createEffect(() => {
    const href = ready()?.href;
    if (!href) return;
    let drawn = true, release: (() => void) | undefined;
    commands().resolveVideo?.(href).then(address => {
      if (!address) return;
      if (!drawn) return address.release();
      release = address.release;
      setCover(address.url);
    }, () => undefined);
    onCleanup(() => { drawn = false; release?.(); setCover(undefined); });
  });
  const status = () => props.output.status === 'ready' ? '' : t(statusKey[props.output.status]);
  return (
    <Show when={ready()} fallback={
      <div class={css.surface}>
        <Show when={pending()} fallback={<span class={css.pill} role="status">{status()}</span>}>
          <PendingOutput label={status()}>
            <Show when={posterUrl()}>{url => <img src={url()} class={css.videoReference} alt="" />}</Show>
          </PendingOutput>
        </Show>
      </div>
    }>{file => (
      <button type="button" class={css.surface} data-pane-opener="" disabled={!commands().onOpenLink}
        title={file().filename} aria-label={t('transcript.outputOpenLabel', { name: file().filename })} onClick={() => open(file().href)}>
        <span class={`${css.videoArtwork} ${css.reveal}`}>
          <Show when={cover()}>{url => <video class={css.image} src={`${url()}#t=0.001`} preload="metadata" muted playsinline
            disablepictureinpicture tabIndex={-1} aria-hidden="true" />}</Show>
          <span class={css.videoPlay} aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 4v16l13-8z" /></svg></span>
          <Show when={timecode(file().duration)}>{duration => <span class={css.videoDuration}>{duration()}</span>}</Show>
        </span>
        <Show when={props.animate}><span class={css.finishScan} aria-hidden="true" /></Show>
      </button>
    )}</Show>
  );
}
