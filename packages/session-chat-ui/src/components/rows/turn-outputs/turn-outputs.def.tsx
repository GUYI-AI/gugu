/** @jsxImportSource solid-js */
import { createMemo, createResource, For, Show } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { FileMark, IconGlobe } from '@session-chat/components/primitives/icons';
import { defineUnit } from '@session-chat/core/units';
import type { MeasureCtx } from '@session-chat/core/define';
import { useChatTranslator } from '@session-chat/localization';
import type { ImageOrFileOutput, OpenedOutput, TurnOutput, TurnOutputsItem } from '@session-chat/model';
import { openedOutputLook } from '@session-chat/state/opened-outputs';
import { FILE_ROW, fileRowsHeight, fileRowStyle } from '@gugu/session-shared/file-row';
import { FileCard, fileTypeText, OpenWithButton } from '../file-card/FileCard';
import { strip } from '../file-card/file-card.css';
import { conversationColumnWidth } from '../message/metrics';
import * as css from './turn-outputs.css';
import { useOpenedImagePreview } from './opened-image-preview';
import { PendingOutput } from './pending-output';
import { TranscriptionTile } from './transcription-tile';
import { VideoTile } from './video-tile';

const widthOf = (ctx: MeasureCtx) => ctx.theme.layout.agentConversation ? conversationColumnWidth(ctx.width, ctx.theme.layout.phone) : ctx.width;
/** A file or a page is a file card; a picture, a video and a transcript in the making are drawn. */
const isFile = (output: TurnOutput) => output.kind === 'opened' && openedOutputLook(output.output).kind !== 'image';
const columnsOf = (width: number) => Math.max(1, Math.min(css.MAX_COLUMNS, Math.floor((width + css.GAP) / (css.SIZE + css.GAP))));

export const turnOutputsUnitDef = defineUnit<TurnOutputsItem, Record<string, never>>({
  kind: 'turn-outputs',
  margin: { top: 10, bottom: 8 },
  vars: {},
  measure(data, ctx) {
    const width = widthOf(ctx);
    const files = data.outputs.filter(isFile), drawn = data.outputs.length - files.length, rows = Math.ceil(drawn / columnsOf(width));
    const tiles = drawn ? rows * Math.min(css.SIZE, width) + (rows - 1) * css.GAP : 0;
    return tiles + (tiles && files.length ? FILE_ROW.gap : 0) + fileRowsHeight(files.map(() => ({ kind: 'file' })), width);
  },
  Render(props) {
    const t = useChatTranslator();
    const outputs = createMemo(() => new Map(props.data.outputs.map(output => [output.id, output])));
    const drawn = createMemo(() => props.data.outputs.filter(output => !isFile(output)).map(output => output.id));
    const files = createMemo(() => props.data.outputs.filter(isFile).map(output => output.id));
    const opened = (id: string) => (outputs().get(id) as Extract<TurnOutput, { kind: 'opened' }>).output;
    return (
      <div data-slot="turn-outputs" style={{ width: `${widthOf(props.ctx.measureCtx!())}px` }}>
        <Show when={drawn().length}>
          <div class={css.grid}>
            <For each={drawn()}>
              {(id, index) => <OutputTile output={() => outputs().get(id)!} index={index()} animate={props.data.active} imageName={t('transcript.outputImage')} />}
            </For>
          </div>
        </Show>
        <Show when={files().length}>
          <div class={`${strip} gg-file-rows`} style={{ ...fileRowStyle(), 'margin-top': drawn().length ? `${FILE_ROW.gap}px` : undefined }}>
            <For each={files()}>{(id) => <OutputFile id={id} output={opened(id)} />}</For>
          </div>
        </Show>
      </div>
    );
  },
});

/** A finished file or page: its type, or why it cannot be opened on this device. */
function OutputFile(props: { id: string; output: OpenedOutput }) {
  const t = useChatTranslator();
  const commands = useCommands();
  const look = () => openedOutputLook(props.output);
  const reason = () => commands().outputUnavailable?.(props.output);
  const canOpen = () => !reason() && !!commands().onOpenOutput;
  return <FileCard outputId={props.id} name={look().name} title={reason() || look().name} icon={look().kind === 'page' ? <IconGlobe /> : undefined} disabled={!canOpen()}
    label={canOpen() ? t('transcript.outputOpenLabel', { name: look().name }) : undefined}
    detail={reason() || (look().kind === 'page' ? t('transcript.outputWebsite') : commands().agentFileDetail?.(fileTypeText(look().name, t)) ?? fileTypeText(look().name, t))}
    onOpen={() => commands().onOpenOutput?.({ output: props.output, itemId: props.id })}
    end={<Show when={canOpen()}><OpenWithButton output={props.output} itemId={props.id} name={look().name} /></Show>} />;
}

function OutputTile(props: { output: () => TurnOutput; index: number; animate: boolean; imageName: string }) {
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
      data-animate={props.animate ? '' : undefined}
      style={{ '--output-delay': `${startedDelay()}ms`, '--output-finish-delay': `${finishedDelay()}ms` }}>
      <Show when={video()}>{output => <VideoTile output={output()} animate={props.animate} />}</Show>
      <Show when={transcription()}>{output => <TranscriptionTile output={output()} animate={props.animate} />}</Show>
      <Show when={imageOrFile()}>{output => <ImageOrFileTile output={output} animate={props.animate} imageName={props.imageName} />}</Show>
    </div>
  );
}

function ImageOrFileTile(props: { output: () => ImageOrFileOutput; animate: boolean; imageName: string }) {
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
  const preview = useOpenedImagePreview(() => (look()?.kind === 'image' ? opened() : undefined));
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
  const reason = () => { const output = opened(); return output && commands().outputUnavailable?.(output); };
  const canOpen = () => !!(image() ? commands().onViewAttachment : opened() && !reason() && commands().onOpenOutput);
  let thumb: HTMLImageElement | undefined;
  const open = () => {
    const dataUrl = image(), output = opened(), id = result().id;
    if (dataUrl) commands().onViewAttachment?.({ attachment: { id, name: name(), kind: 'image', dataUrl }, source: 'tool-output', itemId: id, thumb });
    else if (output && !reason()) commands().onOpenOutput?.({ output, itemId: id });
  };
  return (
    <>
      <button ref={preview.observe} data-pane-opener="" class={css.surface} type="button" disabled={!canOpen()}
        style={{ '--output-finish-delay': revealFromPaint() ? '0ms' : undefined }}
        title={reason() || status() || name()}
        aria-label={canOpen() ? t('transcript.outputOpenLabel', { name: name() }) : undefined} onClick={open}>
        <Show when={image()}>{src => <img ref={thumb} class={result().generated ? `${css.image} ${css.reveal}` : css.image} src={src()} alt={name()} />}</Show>
        <Show when={result().generated && props.animate && image()}><span class={css.finishScan} aria-hidden="true" /></Show>
        <Show when={preview.url()}>{src => <img class={css.openedImage} src={src()} alt={name()} onError={preview.undecodable} />}</Show>
        <Show when={preview.url() ? undefined : look()}>{file => (
          <span class={css.document}>
            <span><Show when={file().kind === 'page'} fallback={<FileMark name={file().name} ink size={28} />}><IconGlobe /></Show></span>
            <strong>{file().name}</strong>
            <small>{reason() || file().extension || t('transcript.outputWebsite')}</small>
          </span>
        )}</Show>
        <Show when={status()}>{label => (
          <Show when={isGenerating()} fallback={<span role="status" class={css.pill}>{label()}</span>}>
            <PendingOutput label={label()} />
          </Show>
        )}</Show>
      </button>
      <Show when={canOpen() && opened()}>{output => <span class={css.menu}><OpenWithButton output={output()} itemId={result().id} name={name()} onPicture /></span>}</Show>
    </>
  );
}
