/**
 * PromptEditor
 *
 * A TipTap (ProseMirror) based prompt input that supports:
 *  - Inline @ mention chips (inserted as atomic nodes, serialized as @label).
 *  - Inline / command chips (insert) or executed side-effects (execute).
 *  - Auto-growing height up to a CSS max-height with scroll overflow.
 *  - Copyable as plain text (mentions/commands flatten to @label / /name).
 *  - Enter to submit (when no suggestion open); Shift+Enter for hard break.
 *
 * Data sources are injected as async callbacks so the component is agnostic
 * to where mentions and commands come from. Prefer `mentionProvider` over
 * `queryMentions` for new integrations.
 */

import { useUiPortalContainerOrBody } from '@session-ui/react/lib/portal-container';
import { CONTENT_MENU_EVENT, type ContentMenuRequest } from '@gugu/session-shared/content-menu';
import { cx } from '@session-ui/styles/utilities/cx';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import type { EditorProps } from '@tiptap/pm/view';
import { StarterKit } from '@tiptap/starter-kit';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
} from 'react';
import type React from 'react';
import { createPortal } from 'react-dom';
import {
  ComboboxPopup,
  type ComboboxPopupHandle,
  type ComboboxPopupItem,
} from '../../primitives/combobox/combobox-popup';
import { fallbackToken } from './command-token';
import { commandQueryItems, currentCommandEmptyLabel, isSettledCommandEmpty, type CommandSuggestionItem } from './command-query-results';
import { buildMentionExtension } from './extensions/mention';
import { buildSlashCommandExtension } from './extensions/slash-command';
import { buildSubmitKeymap } from './extensions/submit-keymap';
import { buildPromptHistoryKeymap } from './extensions/prompt-history-keymap';
import { Dictation, beginDictation } from './extensions/dictation';
import { buildDraftLinkPills, isDraftLinkDisplayEdit, readDraftLinks } from './extensions/link-pills';
import { PromptLinkResolverContext } from './link-resolver';
import { InlineImage, INLINE_IMAGE_NODE } from './extensions/inline-image';
import { compactMentionPath } from './mention-pill-helpers';
import { isEmptyPromptDocument, mentionInsertContent, plainTextDoc, retainDraftLinkNames, serializeDoc, serializeNode, type InlineImageAttrs, type MentionAttrs } from './serialize';
import type {
  CommandItem,
  MentionItem,
  PromptEditorProps,
  PromptEditorRef,
  RenderMentionIcon,
  SubmitChord,
} from './types';
import * as styles from './prompt-editor.css';
import { FileMark } from '../../../file-mark';
import { Plus } from '../../../icons';

function mentionPopupDescription(item: MentionItem, name: string, isStackedAgent: boolean, filePath?: string): string | undefined {
  if (filePath !== undefined) return filePath;
  if (item.role === 'agent') return isStackedAgent ? `${name}: agent` : undefined;
  return item.description ?? item.role ?? (item.name && item.label !== item.name ? item.label : undefined);
}

function mentionToPopupItem(item: MentionItem, renderMentionIcon?: RenderMentionIcon): ComboboxPopupItem {
  if (item.disabled) return { id: item.id, label: item.name ?? item.label, disabled: true };
  const name = item.name ?? item.label;
  const isFile = item.kind === 'file';
  const icon = item.icon ?? renderMentionIcon?.({ id: item.id, label: item.label, name, kind: item.kind, role: item.role, engine: item.engine })
    ?? (isFile ? <FileMark name={name} size={14} /> : undefined);
  const agentTitle = item.role === 'agent' ? item.description?.trim() ?? '' : '';
  const isStackedAgent = item.role === 'agent' && agentTitle.length > 0;
  const filePath = isFile ? compactMentionPath(item.label) : undefined;
  return {
    id: item.id,
    label: isStackedAgent ? agentTitle : name,
    labelContent: item.optionLabel,
    // A file row draws its family mark; an initial avatar would add no
    // information and make same-name files look like duplicates.
    avatarLabel: icon || isFile ? undefined : firstInitial(name),
    icon,
    description: mentionPopupDescription(item, name, isStackedAgent, filePath),
    stacked: isStackedAgent || isFile,
    descriptionMono: isStackedAgent || isFile,
  };
}

function firstInitial(value: string): string {
  const initial = Array.from(value.trim()).find((character) => /\p{L}|\p{N}/u.test(character));
  return initial ? initial.toLocaleUpperCase() : '?';
}

function commandToPopupItem(item: CommandItem, query: string | undefined): ComboboxPopupItem {
  // Command entries show the token the agent will actually receive; prompts
  // (raw text, or a folded block whose token is the text) keep their title.
  const token = item.token ?? fallbackToken(item.name);
  const label =
    item.fileReference || item.keepQuery || item.kind === 'prompt' || item.sectionAction
      ? (item.label ?? item.name)
      : item.inputHint
        ? `${token} ${item.inputHint}`
        : token;
  return {
    id: item.id,
    label,
    description: item.description,
    section: item.section,
    ...(item.sectionAction ? { sectionAction: true, icon: <Plus size={14} /> } : {}),
    typed: item.behavior === 'insert' && !item.kind && !item.fileReference && token === `/${query}`,
  };
}

// ── Internal state tracked by each suggestion render lifecycle ────────────────

interface SuggestionState<T> {
  items: T[];
  rect: DOMRect | null;
  onSelect: (item: T) => void;
  query?: string;
  /** 这批结果是同一个查询重查回来的(不是用户又打了字):弹层按 id 留住原来的高亮。 */
  refreshed?: boolean;
}

function emptySuggestion<T>(): SuggestionState<T> {
  return { items: [], rect: null, onSelect: () => {} };
}

/**
 * Build the `render` factory required by @tiptap/suggestion.
 * We rely on SuggestionProps' default generics because the popup only needs
 * `items`, `clientRect`, and the `command` callback — all of which
 * are invariant regardless of whether we're rendering mentions or commands.
 */
/** 开着的那个弹层:最近一次的 props,以及把一组新结果写进它的那个函数(供「结果变了,再查一次」用)。 */
interface OpenSuggestion {
  props: SuggestionProps | null;
  apply: ((props: SuggestionProps, refreshed?: boolean) => void) | null;
  onOpenChange?: (open: boolean) => void;
}

function makeSuggestionRender<T>(
  setSuggestion: React.Dispatch<React.SetStateAction<SuggestionState<T>>>,
  popupRef: React.RefObject<ComboboxPopupHandle | null>,
  open?: OpenSuggestion
): () => {
  onStart?: (props: SuggestionProps) => void;
  onUpdate?: (props: SuggestionProps) => void;
  onExit?: () => void;
  onKeyDown?: (props: SuggestionKeyDownProps) => boolean;
} {
  return () => {
    // @@@suggestion-empty-is-not-an-answer —— 每敲一个字符,tiptap 的 suggestion 会调**两次**
    // `onUpdate`:先同步一次 `items: []`(异步的 `items()` 还没 resolve),约 3–5ms 后再一次带
    // 真结果。把第一次原样写进 state,弹层就会「空 ⇒ 卸载 ⇒ 又挂上」——**这就是用户看到的闪烁**。
    //
    // 实测(mac1,真 Electron,opencode 会话,敲 `/`+4 个字符):
    //   回调序列 update(n=0) → update(n=3) → update(n=0) → update(n=3) …(每键一对,间隔 2.5–5ms)
    //   弹层节点 adds=5 removes=5 —— 每一键都真的卸载重挂,remove→add 相隔 2–3ms(≈ 一帧空白)
    //
    // ⇒ 空列表**不是一个答案**,它只是「还没算完」。所以:非空立刻生效;空的**延后**一拍,
    //    在延后期内等到非空就取消 —— 真的没有匹配项时那一拍照常落地,菜单该关还是关。
    // ❌ 不能干脆忽略空:`/zzz` 真的匹配不到时,菜单必须关,否则就是一个骗人的菜单。
    // ⚠️ `CLEAR_DELAY_MS` 不是随手挑的:实测那对回调间隔 2.5–5ms,60ms ≈ 4 帧,
    //    比它宽一个数量级,而对「关闭」来说人眼看不出延迟。
    const CLEAR_DELAY_MS = 60;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelPendingClear = () => {
      if (clearTimer === null) return;
      clearTimeout(clearTimer);
      clearTimer = null;
    };
    const apply = (props: SuggestionProps, refreshed = false) => {
      const next: SuggestionState<T> = {
        items: props.items as T[],
        rect: props.clientRect?.() ?? null,
        onSelect: (item) => props.command(item),
        query: props.query,
        refreshed,
      };
      if (next.items.length > 0) {
        cancelPendingClear();
        setSuggestion(next);
        return;
      }
      // Pending queries must drop an earlier no-match hint immediately. Keep an earlier nonempty list
      // during TipTap's provisional [] so the popup doesn't flash on every key.
      setSuggestion(previous => previous.items.some(isSettledCommandEmpty) ? emptySuggestion() : previous);
      // 空 —— 先别信。等一拍;这期间来了非空就当无事发生。
      cancelPendingClear();
      clearTimer = setTimeout(() => {
        clearTimer = null;
        setSuggestion(next);
      }, CLEAR_DELAY_MS);
    };
    const track = (props: SuggestionProps) => {
      if (open) {
        const starting = open.props === null;
        open.props = props;
        open.apply = apply;
        if (starting) open.onOpenChange?.(true);
      }
      apply(props);
    };
    const close = () => {
      if (open) {
        const closing = open.props !== null;
        open.props = null;
        open.apply = null;
        if (closing) open.onOpenChange?.(false);
      }
      // 真退出是确定的,不用等 —— 而且必须取消在飞的那一拍,否则它会在退出之后
      // 再写一次 state,把一个已经关掉的菜单重新写成「空但 rect 还在」。
      cancelPendingClear();
      setSuggestion(emptySuggestion());
    };
    return {
      onStart: track,
      onUpdate: track,
      onExit: close,
      onKeyDown({ event }: SuggestionKeyDownProps) {
        if (event.key === 'Escape') {
          close();
          return true;
        }
        return popupRef.current?.onKeyDown(event) ?? false;
      },
    };
  };
}

/** A transaction the host made (clear, setText, image sync), as opposed to the person's own editing. */
const HOST_EDIT = 'guguHostEdit';
/** The host bringing inline images to its list: refreshed previews and dropped chips, not a change to the words. */
const IMAGE_SYNC = 'guguImageSync';

type NodeWithAttrs<A> = Omit<ProseMirrorNode, 'attrs'> & { attrs: Partial<A> };

function removeMentions(editor: Editor, id: string): void {
  const tr = editor.state.tr;
  const ranges: Array<{ from: number; to: number }> = [];
  editor.state.doc.descendants((node: NodeWithAttrs<MentionAttrs>, pos) => {
    if (node.type.name === 'mention' && node.attrs.id === id) {
      ranges.push({ from: pos, to: pos + node.nodeSize });
    }
  });
  for (const range of ranges.reverse()) tr.delete(range.from, range.to);
  if (ranges.length > 0) editor.view.dispatch(tr);
}

function inlineImageIdsOf(doc: ProseMirrorNode): string[] {
  const ids: string[] = [];
  doc.descendants((node) => { if (node.type.name === INLINE_IMAGE_NODE) ids.push((node.attrs as InlineImageAttrs).id); });
  return ids;
}

// ── Component ─────────────────────────────────────────────────────────────────

export const PromptEditor = forwardRef<PromptEditorRef, PromptEditorProps>(function PromptEditor(
  {
    placeholder = 'Message…',
    emptyHint,
    inputTestId = 'prompt-editor',
    messageChat,
    inputRef,
    enterBehavior = 'submit',
    disabled = false,
    onChange,
    onPasteText,
    hostDropTypes,
    onSubmit,
    clearOnSubmit = true,
    onMentionInsert,
    onMentionMenuOpenChange,
    mentionProvider,
    renderMentionIcon,
    queryMentions,
    queryCommands,
    onCommandMenuOpenChange,
    onCommand,
    getPromptHistory,
    onViewInlineImage,
    onInlineImagesRemoved,
    className,
  },
  ref
) {
  // Stable refs so callbacks inside TipTap extensions always see current values.
  const enterBehaviorRef = useRef(enterBehavior);
  enterBehaviorRef.current = enterBehavior;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const clearOnSubmitRef = useRef(clearOnSubmit);
  clearOnSubmitRef.current = clearOnSubmit;
  const onPasteTextRef = useRef(onPasteText);
  onPasteTextRef.current = onPasteText;
  const hostDropTypesRef = useRef(hostDropTypes);
  hostDropTypesRef.current = hostDropTypes;
  const onMentionInsertRef = useRef(onMentionInsert);
  onMentionInsertRef.current = onMentionInsert;
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const onInlineImagesRemovedRef = useRef(onInlineImagesRemoved);
  onInlineImagesRemovedRef.current = onInlineImagesRemoved;
  const onViewInlineImageRef = useRef(onViewInlineImage);
  onViewInlineImageRef.current = onViewInlineImage;
  const inlineImage = useMemo(() => InlineImage.configure({ onView: (id: string, cell: HTMLElement) => onViewInlineImageRef.current?.(id, cell) }), []);
  const mentionProviderRef = useRef(mentionProvider);
  mentionProviderRef.current = mentionProvider;
  const resolveLink = useContext(PromptLinkResolverContext);
  const linkLookup = useMemo(() => resolveLink ? { resolve: resolveLink, messageChat } : null, [resolveLink, messageChat]);
  const linkLookupRef = useRef(linkLookup);
  linkLookupRef.current = linkLookup;
  const draftLinkPills = useMemo(() => buildDraftLinkPills(() => linkLookupRef.current), []);
  const openMention = useRef<OpenSuggestion>({ props: null, apply: null });
  // 提供方说「结果变了」:弹层还开着就按当前查询再查一次,原地换掉列表(查询期间没换过才写回)。
  useEffect(() => {
    if (!mentionProvider) return;
    const refresh = () => {
      const { props, apply } = openMention.current;
      if (!props || !apply) return;
      void mentionProvider.search(props.query, { requery: true }).then((items) => {
        if (openMention.current.props === props) apply({ ...props, items }, true);
      });
    };
    refresh();
    return mentionProvider.onResultsChanged?.(refresh);
  }, [mentionProvider]);
  const queryMentionsRef = useRef(queryMentions);
  queryMentionsRef.current = queryMentions;
  const commandQueryRevision = useRef(0);
  const queryCommandsRef = useRef(queryCommands);
  queryCommandsRef.current = queryCommands;
  const openCommand = useRef<OpenSuggestion>({ props: null, apply: null });
  openCommand.current.onOpenChange = onCommandMenuOpenChange;

  // Separate suggestion state for @ and / so they don't conflict.
  const [isEmpty, setIsEmpty] = useState(true);
  const [editorDom, setEditorDom] = useState<HTMLElement | null>(null);
  const [mentionSuggestion, setMentionSuggestion] =
    useState<SuggestionState<MentionItem>>(emptySuggestion());
  const [commandSuggestion, setCommandSuggestion] =
    useState<SuggestionState<CommandSuggestionItem>>(emptySuggestion());
  const mentionPopupRef = useRef<ComboboxPopupHandle | null>(null);
  const commandPopupRef = useRef<ComboboxPopupHandle | null>(null);
  // @@@aui-combobox-aria —— WAI-ARIA editable combobox 的**输入框那一半**(#4981)。
  // 弹层那一半已经就位(role=listbox + 每条 role=option + 稳定 id);这里补的是把它们
  // 接到编辑器上的四个属性。id 由这一侧持有,理由见 ComboboxPopup 的 `id` prop 注释。
  const mentionListboxId = useId();
  const commandListboxId = useId();
  // 两个弹层各报各的活动项,❌ 不共用一个 state:共用的话,两边任意一次「我关了 ⇒ null」
  // 都会把另一边正开着的活动项擦掉,读屏器当场丢焦点,而且不会有任何报错。
  const [mentionActiveOptionId, setMentionActiveOptionId] = useState<string | null>(null);
  const [commandActiveOptionId, setCommandActiveOptionId] = useState<string | null>(null);
  const portalContainer = useUiPortalContainerOrBody();
  // The menus are portaled out of the composer, so whatever hides the composer (a session switched away from, a phone
  // chat page it left, both of which stay mounted) never reaches them: they show only while the editor is on screen.
  const [menusHidden, setMenusHidden] = useState(false);
  // A new provider snapshot can arrive without a ProseMirror transaction (e.g. a host catalog read).
  useEffect(() => {
    const { props, apply } = openCommand.current;
    if (menusHidden || !props || !apply) return;
    let current = true;
    void commandQueryItems(queryCommands, props.query, ++commandQueryRevision.current, true).then((items) => {
      if (current && openCommand.current.props === props) apply({ ...props, items }, true);
    });
    return () => { current = false; };
  }, [menusHidden, queryCommands]);

  // We capture the editor in a stable ref so the submit handler can read the doc.
  const editorRef = useRef<ReturnType<typeof useEditor> | null>(null);
  const clearDocument = useCallback((ed: Editor) => {
    ed.chain().setMeta(HOST_EDIT, true).clearContent(true).run();
  }, []);

  // Stable submit callback that reads the doc from the current editor.
  const handleSubmitFromKeymap = useCallback((chord: SubmitChord = 'enter') => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!onSubmitRef.current) return;
    const text = serializeDoc(ed.state.doc);
    if (clearOnSubmitRef.current) clearDocument(ed);
    onSubmitRef.current(text, chord);
  }, [clearDocument]);

  const mentionExtension = useMemo(() => buildMentionExtension(
    {
      items: async ({ query }: { query: string }) => {
        // Prefer mentionProvider over the legacy queryMentions callback.
        const provider = mentionProviderRef.current;
        if (provider) return provider.search(query);
        return (await queryMentionsRef.current?.(query)) ?? [];
      },
      allowSpaces: mentionProvider?.allowSpaces ?? false,
      allow: ({ state, range }) => mentionProviderRef.current?.isQueryActive?.(state.doc.textBetween(range.from + 1, range.to, '\n')) ?? true,
      ...(mentionProvider?.allowSpaces ? { allowedPrefixes: null } : {}),
      render: makeSuggestionRender<MentionItem>(setMentionSuggestion, mentionPopupRef, openMention.current),
      command({ editor, range, props }) {
        const item = props;
        if (item.insertText !== undefined) {
          editor
            .chain()
            .focus()
            .deleteRange(range)
            .insertContentAt(range.from, item.insertText)
            .insertContent(' ')
            .run();
          return;
        }
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContentAt(range.from, mentionInsertContent(item))
          .run();
        onMentionInsertRef.current?.(item);
      },
    }
  ), [mentionProvider?.allowSpaces]);

  const slashExtension = useMemo(() => buildSlashCommandExtension(
    {
      items: async ({ query }: { query: string }) =>
        commandQueryItems(queryCommandsRef.current, query, ++commandQueryRevision.current),
      render: makeSuggestionRender<CommandSuggestionItem>(setCommandSuggestion, commandPopupRef, openCommand.current),
    },
    (item: CommandItem) => {
      onCommandRef.current?.(item);
    }
  ), []);

  const submitKeymap = useMemo(
    () => buildSubmitKeymap(handleSubmitFromKeymap, () => enterBehaviorRef.current),
    [handleSubmitFromKeymap]
  );

  // Read through a ref so a host that rebuilds the getter each render does not rebuild the editor.
  const hasPromptHistory = !!getPromptHistory;
  const getPromptHistoryRef = useRef(getPromptHistory);
  getPromptHistoryRef.current = getPromptHistory;
  // Keep the history walk state and extensions stable across host renders.
  const historyKeymap = useMemo(
    () => buildPromptHistoryKeymap({ getHistory: () => getPromptHistoryRef.current?.() ?? [], restoreText: (text) => plainTextDoc(text, mentionProviderRef.current?.resolve) }),
    []
  );

  // TipTap compares extension identities and editorProps before deciding to update its view.
  // Callbacks read the refs above, so a host render does not need to reset editor options.
  const extensions = useMemo(() => [
      StarterKit.configure({
        // Disable block-level nodes we don't need for a chat input.
        heading: false,
        blockquote: false,
        codeBlock: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        horizontalRule: false,
        // Strike is off for a different reason than the block nodes above: nobody was using it, and
        // nobody could — `serializeDoc` sends plain text, so every mark is dropped on the way out
        // (#5803). Turning it off also hands ⌘⇧S back to the app, where the left-sidebar toggle now
        // lives (#5802); keep those two off the same chord. Owner's call, 2026-09-18 —
        // bold / italic / underline / inline code stay for now, and still carry the same send-time
        // defect.
        strike: false,
        // StarterKit ships Tiptap's Link: it autolinks URLs and emails as you type, draws them as unstyled anchors
        // and opens them on a plain click. The composer is plain text (`serializeDoc` drops marks); links become
        // live once sent, read by the one message dialect. A click here only places the caret.
        link: false,
      }),
      Dictation,
      draftLinkPills,
      mentionExtension,
      slashExtension,
      submitKeymap,
      // The mention/slash popups must keep ↑↓ while they are open. That does NOT follow from the
      // position in this array — TipTap sorts by priority and, at equal priority, the *last* entry
      // wins. It holds because @tiptap/extension-mention ships priority 101 against this one's
      // default 100. `priority: 90` below makes that explicit instead of inherited from a
      // third-party default that could change under us.
      historyKeymap,
      inlineImage,
    ], [draftLinkPills, mentionExtension, slashExtension, submitKeymap, historyKeymap, inlineImage]);
  const editorProps = useMemo<EditorProps>(() => ({
      // Leave composition keys to the IME's native default action and skip submit keymaps.
      handleDOMEvents: { keydown: (_view, event) => event.isComposing || event.keyCode === 229 },
      attributes: {
        class: cx('prompt-editor-content', styles.promptEditorContentClass),
        'data-testid': inputTestId,
        'aria-disabled': String(disabled),
        'aria-label': placeholder,
        'data-placeholder': placeholder,
        'data-prompt-history': hasPromptHistory ? 'enabled' : 'disabled',
        enterkeyhint: enterBehavior === 'newline' ? 'enter' : 'send',
      },
      // Let the host claim long text first; otherwise paste literal text and restore canonical mentions.
      // Open paragraph edges preserve inline placement, just like ProseMirror's normal text paste.
      // File clipboard entries keep using the outer attachment handler. With no text beside them, the paste is claimed
      // here: unclaimed, ProseMirror falls back to `capturePaste`, focusing an off-screen box for 50 ms or more, and an
      // IME composition typed meanwhile is committed there as raw letters (`zhe'ge`) and pasted into the draft.
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (data?.files.length) return !data.types.some((type) => type.startsWith('text/'));
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (!text) return false;
        if (onPasteTextRef.current?.(text) === true) return true;
        const doc = plainTextDoc(text, mentionProviderRef.current?.resolve);
        const slice = Slice.maxOpen(view.state.schema.nodeFromJSON(doc).content);
        const { from, to } = view.state.selection;
        const tr = view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste');
        view.dispatch(readDraftLinks(tr, { from: tr.mapping.map(from, -1), to: tr.mapping.map(to, 1) }));
        return true;
      },
      // 宿主认领的拖放(见 `hostDropTypes`)在这里止步:返回 true = ProseMirror 不再插入任何东西。
      // 它只 preventDefault、不阻断冒泡,所以外层宿主的 onDrop 照旧收到这一次,且只收到一次。
      handleDrop: (_view, event) => {
        const types = hostDropTypesRef.current;
        if (!types?.length) return false;
        const dataTransfer = (event as DragEvent).dataTransfer;
        if (!dataTransfer) return false;
        return types.some((type) => dataTransfer.types.includes(type));
      },
      clipboardTextSerializer: (slice) => {
        // Use serializeNode so mentions/commands within paragraphs are included
        // as @label / /name even when the React NodeView renders them as complex DOM.
        const parts: string[] = [];
        slice.content.forEach((node) => parts.push(serializeNode(node)));
        return parts.join('\n').replace(/\n+$/, '');
      },
    }), [inputTestId, disabled, placeholder, enterBehavior, hasPromptHistory]);
  const onEditorUnmount = useCallback(() => setEditorDom(null), []);
  const editor = useEditor({
    extensions,
    editorProps,
    onCreate({ editor: e }) { setEditorDom(e.view.dom); },
    onUnmount: onEditorUnmount,
    onUpdate({ editor: e, transaction }) {
      if (isDraftLinkDisplayEdit(transaction)) return;
      setIsEmpty(isEmptyPromptDocument(e.state.doc));
      // The person took a picture out of the words (Backspace, cut, select-all + type): the host lets go of it too.
      // The host's own edits (clear after send, restoring a draft, dropping a picture it no longer holds) are not that.
      if (!transaction.getMeta(HOST_EDIT) && onInlineImagesRemovedRef.current) {
        const before = inlineImageIdsOf(transaction.before);
        const after = new Set(inlineImageIdsOf(e.state.doc));
        const removed = before.filter((id) => !after.has(id));
        if (removed.length) onInlineImagesRemovedRef.current(removed);
      }
      const text = serializeDoc(e.state.doc);
      onChange?.(text);
    },
    editable: !disabled,
  });

  useEffect(() => {
    inputRef?.(editorDom);
    return () => inputRef?.(null);
  }, [editorDom, inputRef]);

  useEffect(() => {
    // jsdom has no IntersectionObserver (every Chromium does): there nothing is ever hidden, so the menus just show.
    if (!editorDom || typeof IntersectionObserver === 'undefined') return;
    // Not a ResizeObserver: a retained page is hidden with content-visibility:hidden, whose skipped subtree gets no
    // resize delivery, while an IntersectionObserver reports it as not intersecting (as it does for display:none).
    // A busy page delivers several at once, oldest first: the last one is how it is now.
    const observer = new IntersectionObserver((entries) => setMenusHidden(!entries.at(-1)!.isIntersecting));
    observer.observe(editorDom);
    return () => observer.disconnect();
  }, [editorDom]);

  // Keep stable ref to editor.
  editorRef.current = editor;

  useEffect(() => {
    if (!editor || !editorDom) return;
    const snapshot = (event: Event) => {
      const detail = (event as CustomEvent<ContentMenuRequest>).detail;
      if (detail.action === 'snapshot') detail.editorHistory = { undo: editor.isEditable && editor.can().undo(), redo: editor.isEditable && editor.can().redo() };
      else if (editor.commands[detail.action]()) event.preventDefault();
    };
    editorDom.addEventListener(CONTENT_MENU_EVENT, snapshot);
    return () => editorDom.removeEventListener(CONTENT_MENU_EVENT, snapshot);
  }, [editor, editorDom]);

  useImperativeHandle(ref, () => ({
    beginDictation(placement) {
      return editor ? beginDictation(editor, placement) : null;
    },
    focus(position) {
      editor?.commands.focus(position);
    },
    clear() {
      if (editor) clearDocument(editor);
    },
    followSent() {
      if (!editor) return null;
      const ed = editor;
      // The sent words keep their place through later edits. Any edit inside them, the person's or the host's (a restored
      // or replaced draft), means they are no longer what was sent; only the picture sync (a preview, a chip the host
      // lets go of) moves them without counting as a change.
      let from = 1, to = Math.max(1, ed.state.doc.content.size - 1), touched = false, done = false;
      let settle: ((rest: string, whole: string) => void) | null = null;
      const remaining = () => ed.state.tr.delete(from, to);
      const follow = ({ transaction }: { transaction: Transaction }) => {
        for (const map of transaction.mapping.maps) {
          if (!transaction.getMeta(IMAGE_SYNC)) map.forEach((start, end) => {
            if (start === end ? start > from && start < to : start < to && end > from) touched = true;
          });
          from = map.map(from, 1); to = Math.max(from, map.map(to, -1));
        }
        if (touched) stop();
      };
      // A removal still waiting (the composition never ended) when the editor goes: the caller settles what would remain.
      // It settles after the teardown, whose last flush of the composition reports the draft once more.
      const destroyed = () => {
        stop();
        const rest = serializeDoc(remaining().doc), whole = serializeDoc(ed.state.doc), onSettle = settle;
        if (onSettle) setTimeout(() => onSettle(rest, whole));
      };
      const stop = () => { done = true; ed.off('transaction', follow); ed.off('destroy', destroyed); };
      // Changing the text an IME is composing in ends the composition with its raw letters: wait for it to finish.
      const drop = () => {
        if (done) return;
        if (ed.view.composing) { setTimeout(drop, 100); return; }
        stop();
        if (to > from) ed.view.dispatch(remaining().setMeta('addToHistory', false).setMeta(HOST_EDIT, true));
      };
      ed.on('transaction', follow);
      ed.on('destroy', destroyed);
      return {
        drop(onSettle) {
          if (done) return;
          settle = onSettle;
          drop();
        },
        release: stop,
      };
    },
    getText() {
      if (!editor) return '';
      return serializeDoc(editor.state.doc);
    },
    isEmpty() { return editor ? isEmptyPromptDocument(editor.state.doc) : true; },
    setText(text) {
      if (!editor) return;
      const next = editor.schema.nodeFromJSON(plainTextDoc(text, mentionProviderRef.current?.resolve));
      // Some hosts echo the retained draft after unrelated state changes. An unchanged source must keep its resolved atoms.
      const current = editor.state.doc;
      const echoed = text === serializeDoc(current) && retainDraftLinkNames(current, next);
      if (!current.eq(next) && !echoed) {
        editor.chain().setMeta(HOST_EDIT, true).setContent(next, { emitUpdate: true }).command(({ tr }) => {
          readDraftLinks(tr, { from: 0, to: tr.doc.content.size });
          return true;
        }).run();
      }
    },
    insertText(text, position) {
      if (!editor) return;
      if (position === 'selection') {
        // The editor's model keeps its selection while a picker owns DOM focus.
        // Insert literal text as one undoable edit; don't reparse the rest of the draft.
        editor.view.dispatch(editor.state.tr.insertText(text).scrollIntoView());
        return;
      }
      editor.commands.insertContentAt(position === 'start' ? 0 : editor.state.doc.content.size,
        plainTextDoc(text, mentionProviderRef.current?.resolve).content);
    },
    insertMention(item, options) {
      const chain = editor?.chain().focus();
      if (editor && options?.keepSelection && !editor.state.selection.empty) chain?.setTextSelection(editor.state.selection.to);
      if (item.insertText !== undefined) {
        chain?.insertContent(item.insertText).insertContent(' ').run();
        return;
      }
      chain?.insertContent(mentionInsertContent(item)).run();
      onMentionInsertRef.current?.(item);
    },
    prependMention(item) {
      if (!editor || item.insertText !== undefined) return;
      removeMentions(editor, item.id);
      editor.commands.insertContentAt(1, mentionInsertContent(item));
    },
    removeMention(id) {
      if (editor) removeMentions(editor, id);
    },
    inlineImageIds() {
      return editor ? inlineImageIdsOf(editor.state.doc) : [];
    },
    insertInlineImages(images, at) {
      if (!editor || images.length === 0) return;
      // A drop lands where the pointer is (t3code: the caret is captured before inserting); paste and 「+」 at the caret.
      const dropped = at ? editor.view.posAtCoords(at)?.pos : undefined;
      const from = dropped ?? editor.state.selection.from;
      const before = from > 0 ? editor.state.doc.textBetween(Math.max(0, from - 1), from, '\n', '\ufffc') : '';
      // A space before the chip only when it touches a character; always one after.
      const content = [
        ...(before && !/\s/.test(before) ? [{ type: 'text', text: ' ' }] : []),
        ...images.flatMap((image) => [{ type: INLINE_IMAGE_NODE, attrs: { id: image.id, src: image.src ?? null, name: image.name ?? null } }, { type: 'text', text: ' ' }]),
      ];
      editor.chain().focus().insertContentAt(dropped ?? editor.state.selection, content).run();
    },
    updateInlineImages(images) {
      if (!editor) return;
      const byId = new Map(images.map((image) => [image.id, image]));
      const tr = editor.state.tr;
      const gone: Array<{ from: number; to: number }> = [];
      editor.state.doc.descendants((node: NodeWithAttrs<InlineImageAttrs>, pos) => {
        if (node.type.name !== INLINE_IMAGE_NODE) return;
        const image = byId.get((node.attrs as InlineImageAttrs).id);
        if (!image) { gone.push({ from: pos, to: pos + node.nodeSize }); return; }
        if (node.attrs.src !== (image.src ?? null) || node.attrs.name !== (image.name ?? null)) {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: image.src ?? null, name: image.name ?? null });
        }
      });
      for (const range of gone.reverse()) tr.delete(range.from, range.to);
      if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta(HOST_EDIT, true).setMeta(IMAGE_SYNC, true));
    },
    setMentionPending(id, pending) {
      if (!editor) return;
      let changed = false;
      const tr = editor.state.tr;
      editor.state.doc.descendants((node: NodeWithAttrs<MentionAttrs>, pos) => {
        if (node.type.name !== 'mention' || node.attrs.id !== id) return;
        if (node.attrs.pending === pending) return;
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, pending });
        changed = true;
      });
      if (changed) editor.view.dispatch(tr);
    },
  }), [editor, clearDocument]);

  // Convert suggestion items to ComboboxPopupItem shape.
  const mentionPopupItems = mentionSuggestion.items.map((item) => mentionToPopupItem(item, renderMentionIcon));
  const commandItems = commandSuggestion.items.filter((item): item is CommandItem => !isSettledCommandEmpty(item));
  const commandPopupItems = commandItems.map((item) => commandToPopupItem(item, commandSuggestion.query));
  const commandEmptyLabel = currentCommandEmptyLabel(
    commandSuggestion.items[0], queryCommands, openCommand.current.props?.query, commandQueryRevision.current,
  );
  // What was typed may be a command the menu does not offer now; one that only mentions it must not take its place.
  const typedCommand = commandSuggestion.query?.trim().toLowerCase() ?? '';
  const firstCommand = commandItems.find((item) => !item.sectionAction);
  const firstCommandNamed = [firstCommand?.name, firstCommand?.label].some((name) => name?.toLowerCase().includes(typedCommand));

  const mentionActive = mentionSuggestion.items.length > 0 || Boolean(mentionProvider?.emptyLabel && mentionSuggestion.rect);
  const commandActive = commandPopupItems.length > 0 || Boolean(commandEmptyLabel && commandSuggestion.rect);
  const mentionMenuOpen = mentionActive && !menusHidden;
  useLayoutEffect(() => {
    if (!onMentionMenuOpenChange) return;
    if (mentionMenuOpen) {
      onMentionMenuOpenChange(true);
      return;
    }
    // Give the event that closed the picker time to finish before another popup can handle it.
    const frame = requestAnimationFrame(() => onMentionMenuOpenChange(false));
    return () => cancelAnimationFrame(frame);
  }, [mentionMenuOpen, onMentionMenuOpenChange]);

  /**
   * @@@aui-combobox-aria —— 菜单开着的时候,把编辑器接成一个 editable combobox。
   *
   * ⚠️ **只在开着的时候接,关了就摘干净**,不是一直挂着:
   * 这个编辑器 99% 的时间是在写一条普通消息。常驻 `role="combobox"` 等于告诉读屏器
   * 「这是个组合框」——那是**假的**,而假的语义比缺语义更糟。菜单开着时它才真的是。
   *
   * ⚠️ 属性直接写在 ProseMirror 的 DOM 节点上,❌ 不走 `editor.setOptions({editorProps})`:
   * 那个入口是**整体替换** editorProps,会顺手把 `clipboardTextSerializer` 一起换掉
   * (粘贴时 @提及 / 斜杠命令的序列化就没了)—— 一个为了加四个属性而丢掉的功能。
   *
   * ⚠️ `role` 改了会不会碰到别处:仓里三处键盘导航护栏按
   * `input, textarea, [contenteditable], [role="textbox"]` 判「焦点在输入里」
   * (ChatListPanel / session-keyboard-nav-listener / use-arrow-key-navigation)——
   * 它们同时匹配 `[contenteditable]`,而这个节点始终是 contenteditable,所以照旧命中。
   * e2e 那边没有任何一条按 `getByRole('textbox')` 找这个编辑器(找的都是项目名/URL 那类具名输入)。
   */
  const comboboxOpen = mentionActive || commandActive;
  // 同时开着两个在今天的触发规则下不会发生,但一旦发生,`aria-controls` 与
  // `aria-activedescendant` 必须指向**同一个**列表 —— 所以两者从同一个三元式派生。
  const activeListboxId = commandActive ? commandListboxId : mentionActive ? mentionListboxId : null;
  const activeOptionId = commandActive
    ? commandActiveOptionId
    : mentionActive
      ? mentionActiveOptionId
      : null;
  useEffect(() => {
    const dom = editorDom;
    if (!dom) return;
    if (!comboboxOpen || !activeListboxId) {
      for (const name of [
        'role',
        'aria-expanded',
        'aria-controls',
        'aria-haspopup',
        'aria-activedescendant',
      ]) {
        dom.removeAttribute(name);
      }
      return;
    }
    dom.setAttribute('role', 'combobox');
    dom.setAttribute('aria-expanded', 'true');
    dom.setAttribute('aria-haspopup', 'listbox');
    dom.setAttribute('aria-controls', activeListboxId);
    if (activeOptionId) dom.setAttribute('aria-activedescendant', activeOptionId);
    else dom.removeAttribute('aria-activedescendant');
  }, [editorDom, comboboxOpen, activeListboxId, activeOptionId]);

  return (
    <>
      <div className={cx(styles.editorWrapper, className)}>
        <EditorContent editor={editor} className={styles.editorContent} aria-disabled={disabled} />
        {isEmpty && (
          <span aria-hidden={emptyHint ? undefined : true} data-slot="prompt-editor-placeholder" className={styles.editorPlaceholder}>
            {emptyHint ?? placeholder}
          </span>
        )}
      </div>
      {mentionMenuOpen &&
        createPortal(
          <ComboboxPopup
            ref={mentionPopupRef}
            // 上游 `elements-composer` 的 @提及 / 斜杠命令共用同一个 `composer-menu`
            // 解剖（#4981 A4）。名字由这一面给，弹层本身是通用原语。
            slot="composer-menu"
            id={mentionListboxId}
            onActiveOptionChange={setMentionActiveOptionId}
            items={mentionPopupItems}
            emptyLabel={mentionProvider?.emptyLabel}
            keepActiveOnChange={mentionSuggestion.refreshed}
            anchorRect={mentionSuggestion.rect}
            onSelect={(popupItem) => {
              const original = mentionSuggestion.items.find((m) => m.id === popupItem.id);
              if (original) mentionSuggestion.onSelect(original);
            }}
          />,
          portalContainer
        )}
      {commandActive && !menusHidden &&
        createPortal(
          <ComboboxPopup
            ref={commandPopupRef}
            slot="composer-menu"
            id={commandListboxId}
            onActiveOptionChange={setCommandActiveOptionId}
            items={commandPopupItems}
            emptyLabel={commandEmptyLabel}
            // Where Enter is a new line (a phone), it must not pick what the person never chose.
            autoSelectFirst={enterBehavior === 'submit' && firstCommandNamed}
            keepActiveOnChange={commandSuggestion.refreshed}
            anchorRect={commandSuggestion.rect}
            stacked
            onSelect={(popupItem, key) => {
              const original = commandItems.find((c) => c.id === popupItem.id);
              if (!original) return;
              commandSuggestion.onSelect(original);
              if (key === 'Enter' && enterBehavior === 'submit' && original.behavior === 'insert' && !original.kind && !original.fileReference) {
                handleSubmitFromKeymap();
              }
            }}
          />,
          portalContainer
        )}
    </>
  );
});
