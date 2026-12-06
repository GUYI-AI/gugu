import { Button } from '@session-ui/react/primitives/button';
import { DropdownMenu } from '@session-ui/react/primitives/dropdown-menu';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { cx } from '@session-ui/styles/utilities/cx';
import { ArrowRight, ChevronUp, Clock, Ellipsis, GripVertical, Pencil, Trash2 } from '../../../icons';
import * as React from 'react';
import * as styles from './queued-prompts-band.css';
import { useMessages } from '../../localization/message-provider';

export type ComposerQueuedPrompt = {
  id: string;
  text: string;
  origin: 'manual' | 'typed';
  /** 这家能插话(#6574):悬停主按钮是「插入」(插进当前回合),「⋯」里另有会取消当前回复的「立即发送」。 */
  sendNowSteers?: boolean;
  /**
   * 会话还没连上时排进去的那一句:运行时还没给它在队列里的编号,改、删、挪、立即发送都做不到 ⇒ 只显示、不给操作;
   * 会话一连上就换成能操作的那一份。❌ 摆着按钮、点了才报「没连上」。
   */
  locked?: boolean;
};

type QueuedRowLabels = { reorder: string; edit: string; imageOnly: string; sendNowLabel: string;
  sendNowTitle: string; sendNow: string; cancelAndSend: string; cancelAndSendNote: string; remove: string; actions: string;
  editShort: string; removeShort: string };

export interface QueuedPromptsBandProps {
  prompts: ComposerQueuedPrompt[];
  /**
   * 排队中的那条**显示**成什么。缺席就按原文显示。
   *
   * 排队条打印的是「将要发出去的原文」,而 @ 提及在原文里是它的地址(`@user:<uuid>`)——
   * 输入框里和聊天记录里它都是一枚写着名字的 pill,唯独这里把地址摆到了用户脸上
   * (owner 2026-09-16 实撞)。宿主知道 token → 名字的账,所以由宿主给这一格的显示形态。
   * ⚠️ 只管**显示**:点进去编辑的仍是原文,那是真要发出去的东西,❌ 不能拿显示形态骗人。
   */
  renderPromptText?: (text: string) => React.ReactNode;
  onEdit: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  onReorder: (ids: string[]) => void;
  /** 悬停主按钮:能插话的一条插进当前回合,否则取消当前回复再发(宿主带确认)。 */
  onSendNow: (id: string) => void;
  /** 能插话的一条在「⋯」里另给的「立即发送」:取消当前回复再发。缺席就不给这一项。 */
  onCancelAndSendNow?: (id: string) => void;
  editingId?: string | null;
  /** Whose queue this is (a session): opened by hand, its tray stays open across remounts until that queue is empty. */
  openKey?: string;
  className?: string;
}

/** Queues whose tray was opened by hand, by `openKey`; a queue that empties drops out. */
const openedTrays = new Set<string>();

/**
 * @@@queue-tray - 输入框上沿的待发送托盘(设计 A,gugu-dev#2341):平时折叠成一枚标签(◷ 最早那条 · 共 N 条),
 * 点开向上展开成和输入框连成一体的托盘。新排进来的不自动展开,只让条数闪一下;手动展开后一直开着(切走再回来也是,按
 * `openKey` 记),直到队列清空。
 * 折叠时行仍在 DOM 里(inert):展开靠 grid 行高过渡,宿主和测试按 `data-queued-prompt-id` 找行也不受折叠影响。
 */
export function QueuedPromptsBand({
  prompts, renderPromptText, onEdit, onDelete, onReorder, onSendNow, onCancelAndSendNow, editingId, openKey, className,
}: QueuedPromptsBandProps) {
  const { translate } = useMessages();
  const labels = useRowLabels();
  // A queue that is empty now (also one that emptied while this composer was elsewhere) starts its next tray folded.
  if (prompts.length === 0 && openKey !== undefined) openedTrays.delete(openKey);
  const [open, setOpenState] = React.useState(() => openKey !== undefined && openedTrays.has(openKey));
  const setOpen = (next: boolean) => {
    setOpenState(next);
    if (openKey === undefined) return;
    if (next) openedTrays.add(openKey);
    else openedTrays.delete(openKey);
  };
  const [counted, setCounted] = React.useState(prompts.length);
  const [flash, setFlash] = React.useState(0);
  if (counted !== prompts.length) {
    setCounted(prompts.length);
    if (prompts.length > counted) setFlash(flash + 1);
    if (prompts.length === 0) setOpen(false);
  }
  const drag = useQueueDrag(prompts, onReorder);
  if (prompts.length === 0) return null;
  const content = (prompt: ComposerQueuedPrompt) => prompt.text.trim()
    ? renderPromptText?.(prompt.text) ?? prompt.text.trim()
    : translate('composer.imageOnlyPrompt');
  return (
    <div
      data-slot="composer-queued-prompts" data-composer-top-band="queue" data-open={open || undefined}
      role="region"
      aria-label={`${translate('composer.queuedPrompts')} (${prompts.length})`}
      className={cx(styles.tray, className)}
    >
      <button type="button" className={styles.tab} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Clock className={styles.tabIcon} aria-hidden />
        {open ? <span className={styles.header}>
          {translate('composer.queuedHeader', { count: prompts.length })}
          {prompts.length > 1 ? ` · ${translate('composer.dragToReorder')}` : ''}
        </span> : <>
          <span className={styles.first}>{content(prompts[0])}</span>
          {prompts.length > 1 && <span key={flash} className={styles.count} data-flash={flash > 0 || undefined}>
            {` · ${translate('composer.queuedCount', { count: prompts.length })}`}
          </span>}
        </>}
        {open && <span className={styles.spacer} />}
        <ChevronUp className={styles.chevron} aria-hidden />
      </button>
      <div className={styles.body} inert={!open || undefined}>
        <div className={styles.list} role="list">
          {prompts.map((prompt, index) => (
            <QueuedRow key={prompt.id} prompt={prompt} count={prompts.length} label={labels(index, !!prompt.sendNowSteers)} content={content(prompt)}
              editingId={editingId} drag={drag} onEdit={onEdit} onDelete={onDelete} onSendNow={onSendNow}
              onCancelAndSendNow={prompt.sendNowSteers ? onCancelAndSendNow : undefined} />
          ))}
        </div>
      </div>
    </div>
  );
}

// @@@queued-labels — a row's labels are words of (language, its place, whether sending steers): put into words once per
// language, not on every draw. The composer redraws on every message of a running turn, and translating every row's
// labels each time cost N rows of i18n per message. Only the labels are kept: the row itself is drawn every time, so a
// mention's name that resolves later still shows (the text is not cached).
function useRowLabels() {
  const { locale, translate } = useMessages();
  return React.useMemo(() => {
    const made = new Map<string, QueuedRowLabels>();
    return (index: number, steers: boolean): QueuedRowLabels => {
      const key = `${index}|${steers}`;
      let row = made.get(key);
      if (!row) {
        const place = { index: index + 1 };
        const [sendNowLabel, sendNowTitle, sendNow] = steers
          ? ['composer.steerQueuedPromptNow', 'composer.sendNowSteersTurn', 'composer.steerQueuedPrompt']
          : ['composer.sendQueuedPromptNow', 'composer.sendNowCancelsTurn', 'composer.sendQueuedPrompt'];
        made.set(key, row = {
          reorder: translate('composer.reorderQueuedPrompt', place),
          edit: translate('composer.editQueuedPrompt', place),
          imageOnly: translate('composer.imageOnlyPrompt'),
          sendNowLabel: translate(sendNowLabel, place),
          sendNowTitle: translate(sendNowTitle),
          sendNow: translate(sendNow),
          cancelAndSend: translate('composer.sendQueuedPrompt'),
          cancelAndSendNote: translate('composer.sendNowCancelsTurn'),
          remove: translate('composer.deleteQueuedPrompt'),
          editShort: translate('composer.queuedEdit'),
          removeShort: translate('composer.queuedDelete'),
          actions: translate('composer.queuedPromptActions', place),
        });
      }
      return row;
    };
  }, [locale, translate]);
}

type QueueDrag = ReturnType<typeof useQueueDrag>;

/** A row is held and dragged as a whole; its grip also moves it with the arrow keys. Locked rows neither move nor take a drop. */
function useQueueDrag(prompts: ComposerQueuedPrompt[], onReorder: (ids: string[]) => void) {
  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [overId, setOverId] = React.useState<string | null>(null);
  const ids = prompts.filter((prompt) => !prompt.locked).map((prompt) => prompt.id);
  const reorder = (fromId: string, toId: string) => {
    const index = ids.indexOf(fromId);
    const nextIndex = ids.indexOf(toId);
    if (index === nextIndex || Math.min(index, nextIndex) < 0) return;
    const next = [...ids];
    const [moved] = next.splice(index, 1);
    next.splice(nextIndex, 0, moved);
    onReorder(next);
  };
  const end = () => { setDraggingId(null); setOverId(null); };
  return {
    ids, draggingId, overId, reorder, end,
    start: (event: React.DragEvent<HTMLElement>, id: string) => {
      setDraggingId(id);
      setOverId(null);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    },
    over: (event: React.DragEvent<HTMLElement>, id: string) => {
      if (!draggingId || !ids.includes(id)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setOverId(id);
    },
    leave: (id: string) => setOverId((current) => current === id ? null : current),
    drop: (event: React.DragEvent<HTMLElement>, id: string) => {
      event.preventDefault();
      const draggedId = event.dataTransfer.getData('text/plain') || draggingId;
      if (draggedId) reorder(draggedId, id);
      end();
    },
    step: (event: React.KeyboardEvent<HTMLElement>, id: string) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const target = ids[ids.indexOf(id) + (event.key === 'ArrowUp' ? -1 : 1)];
      if (target) reorder(id, target);
    },
  };
}

function QueuedRow({ prompt, count, label, content, editingId, drag, onEdit, onDelete, onSendNow, onCancelAndSendNow }: {
  prompt: ComposerQueuedPrompt; count: number; label: QueuedRowLabels; content: React.ReactNode; editingId?: string | null; drag: QueueDrag;
  onEdit: (id: string, text: string) => void; onDelete: (id: string) => void; onSendNow: (id: string) => void;
  onCancelAndSendNow?: (id: string) => void;
}) {
  const canAct = !prompt.locked && editingId !== prompt.id;
  const canMove = canAct && drag.ids.length > 1;
  const textClass = cx(styles.promptText, !prompt.text.trim() && styles.emptyText);
  return (
    <div
      role="listitem"
      data-queued-prompt-id={prompt.id}
      className={styles.row}
      draggable={canMove || undefined}
      data-editing={editingId === prompt.id || undefined}
      data-dragging={drag.draggingId === prompt.id || undefined}
      data-drag-over={drag.overId === prompt.id || undefined}
      onDragStart={canMove ? (event) => drag.start(event, prompt.id) : undefined}
      onDragEnd={drag.end}
      onDragOver={(event) => drag.over(event, prompt.id)}
      onDragLeave={() => drag.leave(prompt.id)}
      onDrop={(event) => drag.drop(event, prompt.id)}
    >
      {/* One prompt has nothing to be ordered against: no grip. A locked row among several keeps the grip's place. */}
      {canMove ? <button type="button" className={styles.grip} aria-label={label.reorder} onKeyDown={(event) => drag.step(event, prompt.id)}>
        <GripVertical className={styles.gripIcon} aria-hidden />
      </button> : count > 1 ? <span className={styles.grip} aria-hidden><GripVertical className={styles.gripIcon} /></span> : null}

      {prompt.locked ? (
        <span className={textClass} data-locked="true">{content}</span>
      ) : (
        <button type="button" className={textClass} onClick={() => onEdit(prompt.id, prompt.text)} disabled={!!editingId}
          aria-label={label.edit} title={label.edit}>
          {content}
        </button>
      )}

      {canAct && (
        <div className={styles.actions}>
          <Button type="button" variant="ghost" size="sm" className={styles.sendNow} aria-label={label.sendNowLabel} title={label.sendNowTitle}
            onClick={(event) => { event.stopPropagation(); onSendNow(prompt.id); }}>
            {label.sendNow}
          </Button>
          <RowMenu prompt={prompt} label={label} disabled={!!editingId} onEdit={onEdit} onDelete={onDelete} onCancelAndSendNow={onCancelAndSendNow} />
        </div>
      )}
    </div>
  );
}

function RowMenu({ prompt, label, disabled, onEdit, onDelete, onCancelAndSendNow }: {
  prompt: ComposerQueuedPrompt; label: QueuedRowLabels; disabled: boolean;
  onEdit: (id: string, text: string) => void; onDelete: (id: string) => void; onCancelAndSendNow?: (id: string) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger render={<Button type="button" variant="ghost" size="sm" icon />} aria-label={label.actions} title={label.actions} disabled={disabled}>
        <Ellipsis className={styles.actionIcon} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" side="top" width="content">
        {onCancelAndSendNow && <DropdownMenu.Item onClick={() => onCancelAndSendNow(prompt.id)}>
          <span className={menu.menuRowIcon}><ArrowRight /></span>
          <span className={cx(menu.menuRowLabel, styles.menuLabel)}>
            {label.cancelAndSend}
            <span className={styles.menuNote}>{label.cancelAndSendNote}</span>
          </span>
        </DropdownMenu.Item>}
        <DropdownMenu.Item aria-label={label.edit} onClick={() => onEdit(prompt.id, prompt.text)}>
          <span className={menu.menuRowIcon}><Pencil /></span>
          <span className={menu.menuRowLabel}>{label.editShort}</span>
        </DropdownMenu.Item>
        <div role="separator" className={menu.menuSeparator} />
        <DropdownMenu.Item variant="destructive" aria-label={label.remove} onClick={() => onDelete(prompt.id)}>
          <span className={menu.menuRowIcon}><Trash2 /></span>
          <span className={menu.menuRowLabel}>{label.removeShort}</span>
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
