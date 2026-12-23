/** @jsxImportSource solid-js */
import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark, IconGlobe } from '@session-chat/components/primitives/icons';
import { defineUnit } from '@session-chat/core/units';
import type { MeasureCtx } from '@session-chat/core/define';
import { useChatTranslator } from '@session-chat/localization';
import type { ImageOrFileOutput, TurnOutput, TurnOutputsItem } from '@session-chat/model';
import { openedOutputLook } from '@session-chat/state/opened-outputs';
import { OutputRowEnd } from '../file-change-summary/file-change-controls';
import { conversationColumnWidth } from '../message/metrics';
import * as css from './turn-outputs.css';
import { FirstScreenWait } from './first-screen-wait';
import { arriving, settling } from './first-screen-wait.css';
import { useOpenedImagePreview } from './opened-image-preview';
import { PendingOutput } from './pending-output';
import { TranscriptionTile } from './transcription-tile';
import { VideoTile } from './video-tile';

const widthOf = (ctx: MeasureCtx) => ctx.theme.layout.agentConversation ? conversationColumnWidth(ctx.width, ctx.theme.layout.phone) : ctx.width;
/** One finished work alone is drawn large. What it is decides that, never its picture or whether this device opens it: a card keeps its size. */
const isSingle = (outputs: readonly TurnOutput[]) => outputs.length === 1 && outputs[0]!.kind === 'opened' && openedOutputLook(outputs[0]!.output).firstScreen;
const columnsOf = (width: number) => Math.max(1, Math.min(css.MAX_COLUMNS, Math.floor((width + css.GAP) / (css.SIZE + css.GAP))));

export const turnOutputsUnitDef = defineUnit<TurnOutputsItem, Record<string, never>>({
  kind: 'turn-outputs',
  margin: { top: 10, bottom: 8 },
  vars: {},
  measure(data, ctx) {
    const width = widthOf(ctx);
    if (isSingle(data.outputs)) return css.SINGLE_HEIGHT;
    const rows = Math.ceil(data.outputs.length / columnsOf(width));
    return rows * Math.min(css.SIZE, width) + (rows - 1) * css.GAP;
  },
  Render(props) {
    const t = useChatTranslator();
    const outputs = createMemo(() => new Map(props.data.outputs.map(output => [output.id, output])));
    return (
      <div data-slot="turn-outputs" class={css.grid} style={{ width: `${widthOf(props.ctx.measureCtx!())}px` }}>
        <For each={[...outputs().keys()]}>
          {(id, index) => <OutputTile output={() => outputs().get(id)!} index={index()} single={isSingle(props.data.outputs)} animate={props.data.active} imageName={t('transcript.outputImage')} />}
        </For>
      </div>
    );
  },
});

/** A name too long for its line breaks before its extension or port first, not inside them. */
function BreakableName(props: { name: string }) {
  const at = () => Math.max(props.name.search(/\.[^.\s]+$/), props.name.search(/:\d+/));
  return <Show when={at() > 0} fallback={props.name}>{props.name.slice(0, at())}<wbr />{props.name.slice(at())}</Show>;
}

function OutputTile(props: { output: () => TurnOutput; index: number; single: boolean; animate: boolean; imageName: string }) {
  const transcription = () => { const output = props.output(); return output.kind === 'transcription' ? output : undefined; };
  const video = () => { const output = props.output(); return output.kind === 'video' ? output : undefined; };
  const imageOrFile = () => { const output = props.output(); return output.kind !== 'transcription' && output.kind !== 'video' ? output : undefined; };
  const timedOutput = () => {
    const output = props.output();
    return output.kind === 'transcription' || output.kind === 'video' || output.generated ? output : undefined;
  };
  const startedAt = createMemo(() => timedOutput()?.startedAt);
  const completedAt = createMemo(() => timedOutput()?.completedAt);
  // A steer can collapse the process above this row and recycle its viewport slot. Keep animation time on the call.
  const since = (at?: number) => at === undefined ? 0 : Math.max(0, Date.now() - at);
  const startedDelay = createMemo(() => Math.min(props.index, 4) * 65 - since(startedAt()));
  const finishedDelay = createMemo(() => -since(completedAt()));
  return (
    <div class={css.tile} data-output-id={props.output().id} data-state={transcription()?.status ?? video()?.status ?? props.output().kind}
      data-animate={props.animate ? '' : undefined} data-single={props.single ? '' : undefined}
      style={{ '--output-delay': `${startedDelay()}ms`, '--output-finish-delay': `${finishedDelay()}ms` }}>
      <Show when={video()}>{output => <VideoTile output={output()} animate={props.animate} />}</Show>
      <Show when={transcription()}>{output => <TranscriptionTile output={output()} animate={props.animate} />}</Show>
      <Show when={imageOrFile()}>{output => <ImageOrFileTile output={output} index={props.index} single={props.single} animate={props.animate} imageName={props.imageName} />}</Show>
    </div>
  );
}

function ImageOrFileTile(props: { output: () => ImageOrFileOutput; index: number; single: boolean; animate: boolean; imageName: string }) {
  const t = useChatTranslator();
  const commands = useCommands();
  const result = () => props.output();
  const opened = () => { const value = result(); return value.kind === 'opened' ? value.output : undefined; };
  const look = () => { const output = opened(); return output && openedOutputLook(output); };
  const imageRef = createMemo(() => {
    const value = result();
    return value.kind === 'image-ref' && commands().readToolImage ? value : undefined;
  }, undefined, { equals: (a, b) => a?.itemId === b?.itemId && a?.index === b?.index });
  const [read] = createResource(imageRef, async ({ itemId, index }) => {
    try {
      const image = await commands().readToolImage?.(itemId, index);
      return image && /^image\/[a-z0-9.+-]+$/i.test(image.mimeType) ? `data:${image.mimeType};base64,${image.data}` : null;
    } catch {
      return null;
    }
  });
  const reason = () => { const output = opened(); return output && commands().outputUnavailable?.(output); };
  const preview = useOpenedImagePreview(() => ((look()?.kind === 'image' || look()?.firstScreen) && !reason() ? opened() : undefined));
  // The outline stays until the picture has come over it whole.
  const [drawing, setDrawing] = createSignal(false);
  const waited = createMemo((was) => was || preview.waiting(), false);
  const image = () => {
    const value = result();
    return value.kind === 'image' ? value.dataUrl : value.kind === 'image-ref' ? read() ?? undefined : undefined;
  };
  const status = () => {
    switch (result().kind) {
      case 'pending': return t(result().generated ? 'transcript.outputGeneratingImage' : 'transcript.outputWorking');
      case 'failed': return t('transcript.failed');
      case 'cancelled': return t('transcript.interrupted');
      case 'unavailable': return t('transcript.outputUnavailableImage');
      case 'image-ref': return image() ? '' : t(read.loading ? 'transcript.outputReading' : 'transcript.outputUnavailableImage');
      default: return '';
    }
  };
  const isGenerating = () => result().generated && (result().kind === 'pending' || (result().kind === 'image-ref' && read.loading));
  // A mounted placeholder reveals on paint, even if fetching the image outlasts the tool's completion.
  const revealFromPaint = createMemo((wasPending) => wasPending || (result().generated === true && result().kind === 'pending'), false);
  const name = () => look()?.name ?? props.imageName;
  const canOpen = () => !!(image() ? commands().onViewAttachment : opened() && !reason() && commands().onOpenOutput);
  let thumb: HTMLImageElement | undefined;
  const open = () => {
    const dataUrl = image(), output = opened(), id = result().id;
    if (dataUrl) commands().onViewAttachment?.({ attachment: { id, name: name(), kind: 'image', dataUrl }, source: 'tool-output', itemId: id, thumb });
    else if (output && !reason()) commands().onOpenOutput?.({ output, itemId: id });
  };
  return (
    <>
      <button ref={preview.observe} data-pane-opener="" class={opened() ? `${css.surface} ${css.paper}` : css.surface} type="button" disabled={!canOpen()}
        style={{ '--output-finish-delay': revealFromPaint() ? '0ms' : undefined }}
        title={reason() || status() || name()}
        aria-label={canOpen() ? t('transcript.outputOpenLabel', { name: name() }) : opened() && name()} onClick={open}>
        <Show when={image()}>{src => <img ref={thumb} class={result().generated ? `${css.image} ${css.reveal}` : css.image} src={src()} alt={name()} />}</Show>
        <Show when={result().generated && props.animate && image()}><span class={css.finishScan} aria-hidden="true" /></Show>
        <Show when={look()}>{file => (
          <span class={css.picture} data-slot="output-picture">
            <Show when={drawing() || preview.waiting()}><FirstScreenWait look={file()} index={props.index} /></Show>
            <Show when={preview.url()} fallback={<Show when={!preview.waiting()}>
              <span class={waited() ? settling : undefined}><Show when={file().kind === 'page'} fallback={<FileMark name={file().name} ink size={28} />}><IconGlobe /></Show></span>
            </Show>}>
              {src => <img class={preview.late() ? `${css.openedImage} ${arriving}` : css.openedImage} src={src()} alt="" data-waiting={preview.waiting() ? '' : undefined}
                onLoad={(event) => { setDrawing(true); preview.decoded(); setDrawing(event.currentTarget.getAnimations().length > 0); }} onAnimationEnd={() => setDrawing(false)} onError={preview.undecodable} />}
            </Show>
          </span>
        )}</Show>
        <Show when={status()}>{label => (
          <Show when={isGenerating()} fallback={<span role="status" class={css.pill}>{label()}</span>}>
            <PendingOutput label={label()} />
          </Show>
        )}</Show>
      </button>
      <Show when={opened()}>{output => (
        <span class={css.foot} data-slot="output-foot"><span class={css.footRow}>
          <span>
            <strong><BreakableName name={name()} /></strong>
            <Show when={reason() || (props.single && (look()?.extension || t('transcript.outputWebsite')))}>{line => <small>{line()}</small>}</Show>
          </span>
          <Show when={!reason()}>
            <span class={css.end}><OutputRowEnd output={output()} itemId={result().id} name={name()} canOpen={canOpen()} small={!props.single} /></span>
          </Show>
        </span></span>
      )}</Show>
    </>
  );
}
