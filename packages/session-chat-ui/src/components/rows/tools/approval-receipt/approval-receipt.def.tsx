/** @jsxImportSource solid-js */
/**
 * An answered approval, left in the transcript as the card that asked it (`ask-card.css`): the same line saying what
 * was to be done, the same command or changes, and the answer where the buttons were. The call carries the answer
 * (`ToolApproval`); what it was about is read from the call itself.
 *
 * The card's height depends on how its text wraps and on what the reader has opened, so the row reports what it drew;
 * the estimate holds only until then.
 */
import { diffLines, toolCallName } from '@gugu/session-core/acp/client';
import { approvalHeadline, describeToolCall } from '@gugu/session-core/session-record/live-requests';
import { commandPieces, pathPieces } from '@gugu/session-shared/ask-card';
import '@gugu/session-shared/ask-card.css';
import { IconEdit } from '@session-chat/components/primitives/icons/IconEdit';
import { IconFileText } from '@session-chat/components/primitives/icons/IconFileText';
import { IconSquareTerminal } from '@session-chat/components/primitives/icons/IconSquareTerminal';
import { IconChevronRight } from '@session-chat/components/primitives/icons/OutputIcons';
import type { RenderCtx } from '@session-chat/core/define';
import { defineUnit, type SegmentCtx } from '@session-chat/core/units';
import { useChatTranslator } from '@session-chat/localization';
import type { ChatApprovalReceipt, ToolNode } from '@session-chat/model';
import { For, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js';

export type ApprovalReceipt = {
  kind: 'approval-receipt';
  id: string;
  about: 'command' | 'edit' | 'read' | undefined;
  title: string;
  /** The agent's reason, where the title and the command or files do not already say it. */
  reason: string | undefined;
  /** The command, the files, or what a named tool was handed. */
  detail: string;
  diff: string[];
  result: string;
};

/** The reason, unless the card's title or its command already says it. */
function unsaid(reason: string | undefined, title: string, detail: string): string | undefined {
  return reason && reason !== title && !detail.includes(reason) ? reason : undefined;
}

export function approvalReceiptFromItem(receipt: ChatApprovalReceipt, ctx: SegmentCtx): ApprovalReceipt {
  const call = receipt.call as Exclude<ToolNode, { kind: 'tool-group' }>;
  const approval = call.approval!;
  const t = ctx.translate;
  const line = approvalHeadline(approval, approval.named, approval.title || toolCallName(call));
  const title = line.kind === 'said' ? line.text
    : line.kind === 'editFile' ? t('transcript.approval.editFile', { file: line.file })
    : line.kind === 'editFiles' ? t('transcript.approval.editFiles', { count: line.count })
    : line.kind === 'readFile' ? t('transcript.approval.readFile', { file: line.file })
    : line.kind === 'allowTool' ? t('transcript.approval.allowTool', { tool: line.tool })
    : t(`transcript.approval.${line.kind}`);
  const result = approval.answer.startsWith('reject')
    ? approval.note ? t('transcript.approval.refusedWith', { note: approval.note }) : t('transcript.approval.refused')
    : t(approval.answer === 'allow_always' ? 'transcript.approval.allowedAlways' : 'transcript.approval.allowed');
  // The answer names the files the card asked about (`ToolApproval`): a refused change is in no record, and a read's
  // call need not say which file it was.
  const detail = ((approval.about === 'edit' || approval.about === 'read') && approval.files?.join(', ')) || (describeToolCall(call)?.trim() ?? '');
  return {
    kind: 'approval-receipt',
    id: receipt.id,
    about: approval.about,
    title,
    reason: unsaid(approval.description, title, detail),
    detail,
    diff: approval.diff ? [...approval.diff] : call.kind === 'patch-tool-call' ? diffLines(call.contentBlocks ?? []) : [],
    result,
  };
}

/** What the reader has opened, and what each card measured at a width: kept while the row is off screen. */
const [opened, setOpened] = createSignal<Record<string, boolean>>({});
const [drawn, setDrawn] = createSignal<Record<string, number>>({});
const setOpen = (id: string, open: boolean) => setOpened((all) => (all[id] === open ? all : { ...all, [id]: open }));

/** Before the card is drawn: its frame, head and last row, and a guess at the lines of the reason and the command or files. */
function estimateHeight(item: ApprovalReceipt, width: number): number {
  const frame = 34, head = 28, gap = 12, foot = 32;
  const wrapped = (text: string) => Math.ceil((text.length * 7.2) / Math.max(1, width - 34));
  const said = item.reason ? item.reason.split('\n').reduce((sum, line) => sum + Math.max(1, wrapped(line)), 0) : 0;
  const lines = item.detail ? Math.min(3, wrapped(item.detail)) : 0;
  return frame + head + (said ? gap + said * 20 : 0) + (lines ? gap + lines * 20 : 0) + gap + foot;
}

const pieces = (list: string[]) => <For each={list}>{(piece) => (piece.trim() ? <span>{piece}</span> : piece)}</For>;

/** A command: three lines, the rest on request. */
function Command(props: { item: ApprovalReceipt }) {
  const t = useChatTranslator();
  let code!: HTMLElement;
  const [cut, setCut] = createSignal(false);
  const open = () => !!opened()[props.item.id];
  onMount(() => {
    const fit = () => { if (!open()) setCut(code.scrollHeight > code.clientHeight + 1); };
    const observer = new ResizeObserver(fit);
    observer.observe(code);
    fit();
    onCleanup(() => observer.disconnect());
  });
  return (
    <div class="gg-ask-code" data-slot="approval-detail" data-open={open() ? '' : undefined}>
      <code ref={code}>{pieces(commandPieces(props.item.detail))}</code>
      <button type="button" class="gg-ask-more" hidden={!cut() && !open()} aria-expanded={open()} onClick={() => setOpen(props.item.id, !open())}>
        {t(open() ? 'transcript.approval.showLess' : 'transcript.approval.showAll')}<IconChevronRight />
      </button>
    </div>
  );
}

function Changes(props: { item: ApprovalReceipt }) {
  const t = useChatTranslator();
  const open = () => !!opened()[props.item.id];
  return (
    <details class="gg-ask-fold" data-slot="approval-detail" open={open()} onToggle={(event) => setOpen(props.item.id, event.currentTarget.open)}>
      <summary>
        <code>{pieces(pathPieces(props.item.detail))}</code>
        <span>{t(open() ? 'transcript.approval.showLess' : 'transcript.approval.seeChanges')}<IconChevronRight /></span>
      </summary>
      <pre><For each={props.item.diff}>{(line) => (
        <span data-change={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : undefined}>{line}{'\n'}</span>
      )}</For></pre>
    </details>
  );
}

function detailOf(item: ApprovalReceipt): JSX.Element {
  if (item.diff.length) return <Changes item={item} />;
  if (!item.detail) return null;
  if (item.about === 'edit') return <code class="gg-ask-path" data-slot="approval-detail">{pieces(pathPieces(item.detail))}</code>;
  return <Command item={item} />;
}

function ApprovalReceiptRender(props: { data: ApprovalReceipt; ctx: RenderCtx }) {
  let card!: HTMLDivElement;
  const width = () => props.ctx.measureCtx?.().width;
  onMount(() => {
    const report = () => {
      const at = width(), height = card.offsetHeight;
      if (at === undefined || !height) return;
      const key = `${props.data.id}|${at}`;
      setDrawn((all) => (all[key] === height ? all : { ...all, [key]: height }));
    };
    const observer = new ResizeObserver(report);
    observer.observe(card);
    createEffect(report);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div ref={card} class="gg-ask" role="group" aria-label={`${props.data.title} · ${props.data.result}`} data-slot="approval-receipt">
      <div class="gg-ask-head">
        <span class="gg-ask-tile">{props.data.about === 'edit' ? <IconEdit /> : props.data.about === 'read' ? <IconFileText /> : <IconSquareTerminal />}</span>
        <h3 class="gg-ask-title">{props.data.title}</h3>
      </div>
      {props.data.reason ? <p class="gg-ask-say">{props.data.reason}</p> : null}
      {detailOf(props.data)}
      <div class="gg-ask-foot"><span class="gg-ask-state">{props.data.result}</span></div>
    </div>
  );
}

export const approvalReceiptUnitDef = defineUnit<ApprovalReceipt>({
  kind: 'approval-receipt',
  margin: { top: 8, bottom: 8 },
  estimate: (item, ctx) => estimateHeight(item, ctx.width),
  measure: (item, ctx) => drawn()[`${item.id}|${ctx.width}`] ?? estimateHeight(item, ctx.width),
  Render: ApprovalReceiptRender,
});
