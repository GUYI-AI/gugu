/** Composer model list and its anchored model details. */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Pencil, Search, Sparkles } from '../../../icons';
import { Combobox } from '@session-ui/react/primitives/combobox/combobox';
// 「思考」那一段是**一条有序标尺**,所以是 Slider 而不是一组单选药丸 ——
// 见 composer-thinking.css.ts 的 modelEffortRow 抬头(owner 2026-09-17 指定)。
// ❌ 别退回 RadioGroup:并列选项这个语义本身就说不出"深浅"。
import type { ComboboxRootChangeEventDetails } from '@base-ui/react/combobox';
// 悬浮详情卡与 agent 选择器那张(ComboboxPopover)是同一个原语:同样的开关延时、同样不吃掉父面板的关闭。
import {
  HoverCard,
  isEventInsideInteractiveLayer,
  useHoverCard,
  useHoverCardState,
} from '@session-ui/react/primitives/hover-card';
import { useMessages } from '../../localization/message-provider';
import { contextTierChoice, modelContextLengths } from '@gugu/session-core/models/context-threshold';
import * as styles from './chat-composer.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { menuShowsSearch } from '@session-ui/react/primitives/menu-search-rule';
import { cx } from '@session-ui/styles/utilities/cx';
import { svgDefaultSize } from '@session-ui/styles/effects/svg-helpers.css';
// 圆钮直径的**唯一真源** —— 填充末端要落在圆心上,这里跟着它算,❌ 别再写一遍字面量。
import { ComposerFastMode, type RenderFastModeHint } from './composer-fast-mode';
import { ComposerThinking } from './composer-thinking';
import { sideAwayFromPicker } from './detail-card-side';
import { ContextThresholdChoices, formatModelContextLength, type ComposerContextThresholds } from './context-threshold';

import type {
  ComposerEffortItem,
  ComposerEffortOption,
  ComposerModelItem,
  ComposerModelUpgrade,
} from './composer-options';

/**
 * @@@composer-model-trigger-label — 常驻触发器上剥掉括号,清单里保留全名。
 *
 * owner 2026-09-07:「一般括号里的信息确实是可以忽略的,或者渐进披露的」。
 * 括号内容(`Opus (1M context)` 的那半)是**规格**不是身份:底排那颗按钮的职责是回答
 * 「我现在用的是谁」,一眼扫过去要短;规格是打开清单挑的时候才需要分辨的。
 *
 * ⚠️ 所以这条**只作用于触发器**。清单里必须留全名 —— Claude Code 的目录里
 * `Opus` 与 `Opus (1M context)` 同时存在,剥了就变成两条一模一样的、选不出来。
 * 判据钉在 `composer-model-menu-3249.test.tsx`:剥后触发器短、清单两条仍可分辨。
 *
 * 剥不干净就原样返回(全名就是一对括号时,剥完是空串)—— 宁可长,不可空。
 */
const MODEL_PARENTHETICAL = /\s*[（(][^()（）]*[)）]/g;

function stripModelParenthetical(label: string): string {
  return label.replace(MODEL_PARENTHETICAL, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * ⚠️ 括号也可能**就是身份**(#6335):Antigravity 的目录是 `Gemini 3.8 Flash (High)` /
 * `(Medium)` / `(Low)` 三条,没有一条叫光秃秃的 `Gemini 3.8 Flash` —— 剥掉以后三档长得
 * 一模一样,底排那颗按钮就答不出「我现在用的是谁」。判据:剥后的名字被**两条以上**共享、
 * 且清单里**没有**一条本来就叫这个名字 ⇒ 括号是变体身份,留全名。
 * Claude 那对(`Opus` 与 `Opus (1M context)`)不受影响:`Opus` 本身在清单里,括号仍是规格。
 * `siblings` 是同一张清单里各条触发器会用的名字(不传 = 旧行为,一律剥)。
 */
export function composerModelTriggerLabel(label: string, siblings: readonly string[] = []): string {
  const stripped = stripModelParenthetical(label);
  if (!stripped) return label;
  if (stripped !== label && !siblings.includes(stripped)) {
    const sharing = siblings.filter((name) => stripModelParenthetical(name) === stripped).length;
    if (sharing >= 2) return label;
  }
  return stripped;
}

/**
 * The one model-search rule, for the phone and desktop model lists alike. Besides the model itself it matches who
 * offers it (provider, group, row tag, compact label): owner 11-25 removed the provider groups from the menu and left
 * finding one provider's models to the search ("OpenAI", "智谱", "Gugu"). Platform rows carry their localized Gugu
 * source only in the compact label.
 */
export function modelMatchesSearch(search: string, model: {
  id: string; name: string; shortName?: string; description?: string; providerLabel?: string; groupLabel?: string; tag?: string;
}): boolean {
  const query = search.trim().toLocaleLowerCase();
  return !query || [model.id, model.name, model.shortName, model.description, model.providerLabel, model.groupLabel, model.tag]
    .some(value => value?.toLocaleLowerCase().includes(query));
}

// ── Model panel shape ─────────────────────────────────────────────────────────

/** 模型面板长什么样:开不开,以及「模型」那一行由谁占。 */
export type ComposerModelPanel =
  | { kind: 'hidden' }
  | { kind: 'shown'; modelRow: 'list' | 'none' };

/** 有模型才画清单；实际设置提示或思考档位也能单独打开面板。 */
export function resolveComposerModelPanel(input: {
  modelCount: number;
  effortCount: number;
  /** An actual preparation or setting notice keeps an empty menu reachable. */
  notice?: boolean;
}): ComposerModelPanel {
  const modelRow = input.modelCount > 0 ? 'list' : 'none';
  if (modelRow === 'none' && input.effortCount === 0 && !input.notice) return { kind: 'hidden' };
  return { kind: 'shown', modelRow };
}

// ── Model tooltip ─────────────────────────────────────────────────────────────

import { metadataSeparator } from '@gugu/session-shared/format';

/**
 * 模型条目的悬浮说明。原来这些信息在一张 hover 详情卡里,Codex 的设置面板没有那一层,
 * 卡片随弹层重构一起去掉了 —— 但 modelFeatures 是插件真声明过的数据,不能跟着卡片一起
 * 消失,所以折进条目的 title,信息还在,只是不再占一块面板。
 */
export function modelTitle(item: ComposerModelItem, translate: ReturnType<typeof useMessages>['translate'], locale: string): string | undefined {
  const parts: string[] = [];
  if (item.description) parts.push(item.description);
  const f = item.modelFeatures;
  if (f?.contextWindowSize !== undefined) parts.push(`${translate('composer.modelDetailContext')} ${formatModelContextLength(f.contextWindowSize)}`);
  if (f?.speed !== undefined) parts.push(`${translate('composer.modelDetailSpeed')} ${f.speed}/5`);
  if (f?.intelligence !== undefined) parts.push(`${translate('composer.modelDetailIntelligence')} ${f.intelligence}/5`);
  return parts.length > 0 ? parts.join(metadataSeparator(locale)) : undefined;
}

type ModelDetailProps = {
  item: ComposerModelItem;
  contextThresholds?: ComposerContextThresholds;
  efforts?: ComposerEffortItem[];
  effort?: ComposerEffortItem;
  onEffortChange?: (id: string) => void;
  onContextCommit: () => void;
  contextEffort?: string;
  keyboardEntry: number;
  onReturn: () => void;
  fastControl?: React.ReactNode;
  onDisabledAction?: () => void;
  /** The model list this card sits beside: the card's lists open on its other side. */
  picker?: HTMLElement | null;
};

function modelContextControl(item: ComposerModelItem, contextThresholds: ComposerContextThresholds | undefined) {
  const f = item.modelFeatures;
  const threshold = !item.disabled ? contextThresholds?.(item.id, f?.contextWindowSize) : undefined;
  if (!threshold?.selectWindow) return null;
  const maximum = threshold.windowMaximum ?? f?.contextWindowSize;
  const reported = modelContextLengths(f?.contextLengths, f?.defaultContextLength, maximum);
  const lengths = reported?.contextLengths ?? (maximum ? contextTierChoice(maximum).contextLengths : []);
  return { threshold, lengths: lengths.filter(value => value >= (threshold.windowMinimum ?? threshold.minimum + 1)),
    window: threshold.selectedWindow ?? reported?.defaultContextLength ?? maximum };
}

function lockedModelEffortReason(efforts: ModelDetailProps['efforts'], translate: ReturnType<typeof useMessages>['translate']) {
  return efforts?.length && efforts.every(level => level.disabled)
    ? efforts[0]?.disabledReason ?? translate('composer.effortLocked') : undefined;
}

function useModelDetailMenu(keyboardEntry: number, canChooseEffort: boolean) {
  const detail = useRef<HTMLDivElement>(null);
  const effortTrigger = useRef<HTMLButtonElement>(null);
  const submenu = useHoverCard({ openDelay: 100, closeDelay: 300, safeTriangle: true, delaySwitch: true });
  const submenuState = useHoverCardState(submenu);
  const submenuId = React.useId();
  const focusSubmenu = useRef(false);
  const showSubmenu = submenu.show;
  const lockedEffortReasonId = React.useId();
  useEffect(() => {
    if (!keyboardEntry) return;
    if (effortTrigger.current && canChooseEffort) {
      focusSubmenu.current = true;
      showSubmenu('effort', effortTrigger.current);
    } else {
      const current = detail.current;
      (current?.querySelector<HTMLElement>('button:enabled') ?? current)?.focus({ preventScroll: true });
    }
  }, [keyboardEntry, canChooseEffort, showSubmenu]);

  const submenuTrigger = (key: 'effort' | 'context') => {
    const open = submenuState.open && submenuState.activeKey === key;
    const show = (button: HTMLButtonElement, keyboard: boolean) => {
      focusSubmenu.current = keyboard;
      showSubmenu(key, button);
    };
    return {
      'aria-haspopup': 'dialog' as const, 'aria-expanded': open, 'aria-controls': open ? submenuId : undefined,
      ...submenu.getRowHoverProps(key, () => { focusSubmenu.current = false; }),
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => show(event.currentTarget, event.detail === 0),
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        show(event.currentTarget, true);
      },
    };
  };
  return { detail, effortTrigger, lockedEffortReasonId, submenu, submenuState, submenuId, focusSubmenu, submenuTrigger };
}

function modelDetailKeyHandler(closeSubmenu: () => void, onReturn: () => void) {
  return (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      if (event.key === 'ArrowLeft' && event.target instanceof HTMLInputElement && event.target.selectionStart !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu();
      onReturn();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const scope = event.target.closest('[data-slot="popover-content"]');
    const controls = [...(scope?.querySelectorAll<HTMLElement>('button:enabled, input:enabled') ?? [])];
    if (!controls.length) return;
    const index = controls.indexOf(event.target);
    const next = event.key === 'ArrowDown' ? (index + 1) % controls.length : index <= 0 ? controls.length - 1 : index - 1;
    event.preventDefault();
    event.stopPropagation();
    controls[next]?.focus({ preventScroll: true });
  };
}

/** A model card shows the host's facts when available and explains disabled choices. */
/** The width of the card's thinking / context list (`detailSubmenu`, 11.5rem), for choosing the side it fits on. */
const SUBMENU_WIDTH = 184;

function ModelDetail({ item, contextThresholds, efforts, effort, onEffortChange, onContextCommit,
  contextEffort, keyboardEntry, onReturn, fastControl, onDisabledAction, picker }: ModelDetailProps) {
  const { translate } = useMessages();
  const canEditEffort = (efforts?.length ?? 0) > 1 && !!onEffortChange;
  const canChooseEffort = canEditEffort && !!efforts?.some(level => !level.disabled);
  const contextControl = modelContextControl(item, contextThresholds);
  const effortLabel = translate('composer.thinkingStrength');
  const lockedEffortReason = lockedModelEffortReason(efforts, translate);
  const { detail, effortTrigger, submenu, submenuTrigger, submenuState, submenuId, focusSubmenu, lockedEffortReasonId } = useModelDetailMenu(keyboardEntry, canChooseEffort);
  const submenuAnchor = submenuState.anchor;
  const [submenuSide, setSubmenuSide] = useState<ReturnType<typeof sideAwayFromPicker>>(null);
  useLayoutEffect(() => {
    if (submenuState.open) setSubmenuSide(sideAwayFromPicker(submenuAnchor, picker ?? null, SUBMENU_WIDTH + styles.BESIDE_GAP));
  }, [submenuState.open, submenuAnchor, picker]);
  const initialSubmenuFocus = () => {
    if (!focusSubmenu.current) return false;
    const popup = detail.current?.ownerDocument.getElementById(submenuId);
    return popup?.querySelector<HTMLElement>('button[aria-pressed="true"]:enabled')
      ?? popup?.querySelector<HTMLElement>('button:enabled, input:enabled') ?? true;
  };
  function detailTrigger(key: 'context' | 'effort', label: string, value?: string) {
    return <button type="button" data-slot="popover-trigger" className={styles.plainSubmenuRow}
      ref={key === 'effort' ? effortTrigger : undefined} {...submenuTrigger(key)}>
      <span className={menu.menuRowLabel}>{label}</span>
      <span className={menu.menuRowTrailing}>{value}</span>
      <ChevronRight size={14} aria-hidden className={menu.menuRowChevron} />
    </button>;
  }
  function renderDetailSubmenu() {
    const content = submenuState.open && (submenuState.activeKey === 'context' ? (
      contextControl && <ContextThresholdChoices threshold={contextControl.threshold} onCommit={onContextCommit}
        lengths={contextControl.lengths} defaultLength={contextControl.window} effort={contextEffort} />
    ) : (
      <>
        <div className={menu.menuGroupLabel}>{effortLabel}</div>
        {efforts?.map(level => (
          <button type="button" key={level.id} disabled={level.disabled} aria-pressed={effort?.id === level.id}
            className={styles.plainMenuRow} title={level.disabledReason}
            aria-describedby={lockedEffortReason ? lockedEffortReasonId : undefined}
            onClick={() => onEffortChange?.(level.id)}>
            <span className={menu.menuRowLabel}>{level.name}</span>
            {effort?.id === level.id && <Check className={menu.menuRowCheck} size={16} aria-hidden />}
          </button>
        ))}
        {lockedEffortReason && <p id={lockedEffortReasonId} className={menu.menuNote}>{lockedEffortReason}</p>}
      </>
    ));
    // The list opens outward: beside the card on the side away from the model list (the card itself sits on whichever
    // side of the list had room), the offset clearing the card's own padding; below its row when neither side has room.
    // ❌ Towards the list: it covered the model list it belongs to (UI-154).
    const side = submenuSide ?? 'right';
    return <HoverCard id={submenuId} anchor={submenuAnchor} ownPopup={submenuAnchor?.closest<HTMLElement>('[data-hover-card]')}
      controller={submenu} side={side} align="start" sideOffset={side === 'bottom' ? 4 : styles.MODEL_DETAIL_PAD_X + styles.BESIDE_GAP}
      collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
      className={cx(menu.menuSurfaceOnPopover, styles.detailSubmenu)}
      initialFocus={initialSubmenuFocus}>
      {content}
    </HoverCard>;
  }

  return (
    <div ref={detail} data-slot="composer-model-detail" className={styles.modelDetailBody} tabIndex={-1}
      onKeyDown={modelDetailKeyHandler(submenu.close, onReturn)}>
      <div className={styles.modelDetailHead}>
        <span className={styles.modelDetailName}>{item.name}</span>
        {item.description && !item.creditRate && <div className={styles.modelDetailTier}>{item.description}</div>}
      </div>
      {item.creditRate && <div className={styles.modelDetailRow}>
        <span>{translate('composer.modelDetailRate')}</span>
        <span className={styles.modelDetailRateValue} data-slot="composer-model-detail-rate">
          {translate('composer.modelDetailRateValue', { rate: item.creditRate })}
        </span>
      </div>}
      {canEditEffort && detailTrigger('effort', effortLabel, effort?.name)}
      {fastControl}
      {contextControl && detailTrigger('context', translate('composer.contextWindowThreshold'),
        contextControl.window ? formatModelContextLength(contextControl.window) : undefined)}
      {renderDetailSubmenu()}
      {item.disabled && item.disabledReason && (
        <p className={styles.modelDetailSummary}>{item.disabledReason}</p>
      )}
      {item.disabled && item.disabledAction && onDisabledAction && (
        <button type="button" className={styles.modelPanelFooterAction} onClick={onDisabledAction}>
          {item.disabledAction.label}
        </button>
      )}
    </div>
  );
}

// ── The menu ──────────────────────────────────────────────────────────────────

export interface ComposerModelMenuProps {
  /** `resolveComposerModelPanel` 的结果。`hidden` 时整颗触发器不渲染。 */
  panel: ComposerModelPanel;
  disabled?: boolean;
  /** The trigger keeps the current agent's description alongside its model name. */
  triggerTitle?: string;
  modelItems: ComposerModelItem[];
  selectedModel?: string;
  /** @@@unknown-slot Reserves the model label while the options or persisted choice load. */
  modelUnknown?: boolean;
  /** What this control read the last time, drawn in that slot's place while `modelUnknown`. */
  lastShown?: { name: string; icon?: ReactNode; effort?: string };
  /** `effortPicked`: the person picked `effortId` themselves while switching (gugu-dev#1579), not carried over. */
  onModelChange?: (modelId: string, effortId?: string, effortPicked?: boolean, enableFast?: true) => void;
  effortOptionsForModel?: (modelId: string) => Record<string, ComposerEffortOption> | null;
  /** A changing nonzero request opens the panel, including from model repair actions. */
  openRequest?: number;
  openEffortRequest?: number;
  /** The desktop host can expose this mounted menu as a command. */
  registerOpenCommand?: (trigger: HTMLButtonElement, open: () => void) => () => void;
  settingNotice?: string | null;
  /** See `modelMenuNotice` on the composer. */
  menuNotice?: string;
  onOpen?: () => void;
  catalogRetry?: { reason: string; label: string; detail: string; run: () => void };
  /** 底部「管理模型」:宿主打开设置里的「模型」那一页(#7056)。不给 = 不画。 */
  onManageModels?: () => void;
  manageModelsNotice?: string;
  /** 底部「升级解锁更多模型」(免费档才有,见 `ComposerModelUpgrade`)。 */
  modelUpgrade?: ComposerModelUpgrade | null;
  onModelUpgrade?: () => void;
  contextThresholds?: ComposerContextThresholds;
  effortItems: ComposerEffortItem[];
  selectedEffort?: string;
  onEffortChange?: (effortId: string) => void;
  defaultEffort?: string;
  /** Only an explicitly chosen effort follows a model switch. */
  pickedEffort?: string;
  /** Undefined means the current model/route does not offer Fast. */
  fastMode?: boolean;
  onFastModeChange?: (enabled: boolean) => void;
  renderFastModeHint?: RenderFastModeHint;
  phoneActions?: boolean;
}

/** The model name's place while the options are unknown: one line tall, a short name wide (@@@unknown-slot). */
const UNKNOWN_MODEL_NAME = {
  display: 'inline-block', width: '5em', height: '1lh', verticalAlign: 'top',
  borderRadius: 'var(--radius-control)', background: 'var(--muted)',
} as const;

const modelOptions = (panel: HTMLElement | null) =>
  [...(panel?.querySelectorAll<HTMLElement>('[data-model-option-id]:not([data-disabled])') ?? [])];

function useComposerModelMenuOpen({
  onOpen, panel, disabled, registerOpenCommand, openRequest,
}: Pick<ComposerModelMenuProps, 'onOpen' | 'panel' | 'disabled' | 'registerOpenCommand' | 'openRequest'>) {
  const [modelPanelOpen, setModelPanelOpen] = useState(false);
  const [search, setSearch] = useState('');
  const onOpenRef = useRef(onOpen);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const focusListOnOpen = useRef(false);
  onOpenRef.current = onOpen;
  const openModelPanel = useCallback(() => {
    onOpenRef.current?.();
    focusListOnOpen.current = true;
    setModelPanelOpen(true);
  }, []);
  useEffect(() => {
    const trigger = modelTrigger.current;
    if (trigger && panel.kind === 'shown' && !disabled) return registerOpenCommand?.(trigger, openModelPanel);
  }, [registerOpenCommand, openModelPanel, panel.kind, disabled]);
  useEffect(() => {
    if (openRequest) openModelPanel();
  }, [openRequest, openModelPanel]);
  // Each opening starts from the whole list.
  useEffect(() => {
    if (!modelPanelOpen) setSearch('');
  }, [modelPanelOpen]);
  return { modelPanelOpen, setModelPanelOpen, modelTrigger, openModelPanel, focusListOnOpen, search, setSearch };
}

/**
 * How long the pointer rests on a row before its detail card opens. A list scrolling under a still pointer passes
 * rows by; each card it opened and closed on the way cost a slow frame (positioning, focus return, layout).
 */
const MODEL_DETAIL_DWELL_MS = 300;

/** True while the model list scrolls: rows passing under the pointer then do not take the highlight. */
// Hold the row highlight while the list scrolls under a still pointer: base-ui moves it on mousemove and clears it
// on pointerout. Stopping those at the panel keeps scrolling out of React, so the rows never re-render for it.
function useHoldHighlightWhileScrolling(panel: HTMLElement | null) {
  useEffect(() => {
    if (!panel) return;
    let scrolling = false;
    const start = () => { scrolling = true; };
    const end = () => { scrolling = false; };
    const hold = (event: Event) => { if (scrolling) event.stopPropagation(); };
    panel.addEventListener('scroll', start, { capture: true, passive: true });
    panel.addEventListener('scrollend', end, { capture: true });
    panel.addEventListener('mousemove', hold, { capture: true });
    panel.addEventListener('pointerout', hold, { capture: true });
    return () => {
      panel.removeEventListener('scroll', start, { capture: true });
      panel.removeEventListener('scrollend', end, { capture: true });
      panel.removeEventListener('mousemove', hold, { capture: true });
      panel.removeEventListener('pointerout', hold, { capture: true });
    };
  }, [panel]);
}

function useComposerModelRowDetail(modelPanelOpen: boolean) {
  // Anchor the detail card to the active row before an open or close.
  const detailCard = useHoverCard({ openDelay: MODEL_DETAIL_DWELL_MS, closeDelay: 300, safeTriangle: true });
  const [keyboardEntry, setKeyboardEntry] = useState(0);
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  const [repairTarget, setRepairTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!panelEl || !modelPanelOpen || !repairTarget) return;
    panelEl.querySelector(`[data-model-option-id="${CSS.escape(repairTarget)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [panelEl, modelPanelOpen, repairTarget]);

  // Mounting the list can put a row under a parked pointer. A boundary event is not a handoff from the keyboard.
  const keyboardOwnsDetail = () => keyboardEntry > 0 && detailCard.getState().open;
  const detailHoverProps = (key: string): ReturnType<typeof detailCard.getRowHoverProps> => {
    const hover = detailCard.getRowHoverProps(key, () => setKeyboardEntry(0));
    return {
      onMouseEnter(event) { if (!keyboardOwnsDetail()) hover.onMouseEnter(event); },
      onMouseLeave(event) { if (!keyboardOwnsDetail()) hover.onMouseLeave(event); },
      onMouseMove(event) {
        if (!keyboardOwnsDetail()) hover.onMouseMove?.(event);
        else if (event.movementX || event.movementY) hover.onMouseEnter(event);
      },
    };
  };
  return { detailCard, keyboardEntry, setKeyboardEntry, panelEl, setPanelEl, repairTarget, setRepairTarget, detailHoverProps };
}

function useComposerModelListFocus(
  modelPanelOpen: boolean, panelEl: HTMLElement | null, focusListOnOpen: React.RefObject<boolean>,
  selectedRowId: string | undefined, modelCount: number,
) {
  useEffect(() => {
    if (!modelPanelOpen || !panelEl || !focusListOnOpen.current) return;
    const options = modelOptions(panelEl);
    const initial = options.find(option => option.dataset.modelOptionId === selectedRowId) ?? options[0];
    const target = initial ?? panelEl.querySelector<HTMLElement>('[data-testid="composer-model-manage"]');
    if (!target) return;
    focusListOnOpen.current = false;
    // @@@open-focus-no-scroll Let the combobox place the panel before the list scrolls to the focused row.
    target.focus({ preventScroll: true });
  }, [modelPanelOpen, panelEl, selectedRowId, modelCount, focusListOnOpen]);
}

/**
 * @@@model-search-field — a plain field, ❌ `Combobox.Input`: base-ui sends any focus inside the list back to an
 * input placed in the popup (`ComboboxPopup` onFocus), while this menu keeps real focus on its rows (arrow keys,
 * → into the detail card). The field narrows the items handed to the combobox; ArrowDown steps into the rows.
 * It also finds a model by its provider, which the rows do not show, so it is there at any length (@@@menu-long-list).
 */
function ModelSearchField({ models, value, onChange, label }: { models: number; value: string; onChange: (value: string) => void; label: string }) {
  if (!menuShowsSearch(models, { matchesHidden: true })) return null;
  return (
    <div data-slot="composer-model-search-row" className={cx(menu.menuSearch, styles.modelSearchField)}>
      <Search size={14} aria-hidden />
      <input className={menu.menuSearchInput} value={value} aria-label={label} placeholder={label} data-testid="composer-model-search"
        onChange={event => {
          // The panel opens upward from the trigger: keep its opened height so the field does not slide down as
          // rows filter out.
          const panel = event.currentTarget.closest<HTMLElement>('[data-slot="combobox-content"]');
          if (panel && !panel.style.minHeight) panel.style.minHeight = `${panel.offsetHeight}px`;
          onChange(event.currentTarget.value);
        }}
        onKeyDown={event => {
          const first = modelOptions(event.currentTarget.closest<HTMLElement>('[data-slot="combobox-content"]'))[0];
          if (event.key !== 'ArrowDown' || event.nativeEvent.isComposing || !first) return;
          event.preventDefault();
          first.focus();
        }} />
    </div>
  );
}

function renderModelPanelEnd(onManageModels: (() => void) | undefined, closeAfterSelection: () => void, translate: ReturnType<typeof useMessages>['translate'], notice?: string) {
  return onManageModels && (
    <div data-slot="composer-model-footer">
      {/* The list scrolls sideways at the first pixel past its content box: the line spans that box, not past it. */}
      <div role="separator" className={menu.menuSeparator} style={{ marginInline: 0 }} />
      <button
        type="button"
        className={styles.plainMenuRow}
        onClick={() => {
          closeAfterSelection();
          onManageModels();
        }}
        data-testid="composer-model-manage"
      >
        <span className={menu.menuRowIcon} aria-hidden="true"><Pencil size={14} /></span>
        <span className={menu.menuRowLabel}>{translate('composer.manageModels')}</span>
        {notice && <span className={menu.menuRowTrailing}>{notice}</span>}
      </button>
    </div>
  );
}

const effortInEffect = <T extends { id: string }>(levels: readonly T[], selected: string | undefined, fallback: string | undefined): T | undefined =>
  levels.find(item => item.id === selected) ?? levels.find(item => item.id === fallback);

/** The level the closed model control names: none where there is no choice of levels. */
export function composerTriggerEffort<T extends { id: string }>(efforts: readonly T[], selected: string | undefined, fallback: string | undefined): T | undefined {
  const levels = efforts.filter(({ id }) => id.toLowerCase() !== 'default');
  return levels.length > 1 ? effortInEffect(levels, selected, fallback) : undefined;
}

/** The model control's face, on the trigger and in its place while there is no menu yet. */
function modelTriggerFace(icon: ReactNode, label: ReactNode, effort: string | undefined) {
  return <>
    {icon && <span className={styles.modelTriggerIcon} aria-hidden="true">{icon}</span>}
    {/* Read the label separately from the effort indicator. */}
    <span data-slot="composer-model-trigger-label" className={styles.modelTriggerLabel}>{label}</span>
    {/* The separator is for speech and text extraction. Flex gap adds the visible space. */}
    {effort && <>{' '}<span data-slot="composer-effort" className={styles.modelTriggerEffort}>{effort}</span></>}
  </>;
}

/** Before the options are read there is no menu to open, only what the control last read. */
function lastShownTrigger(last: ComposerModelMenuProps['lastShown']) {
  return last ? <span role="status" aria-busy="true" className={cx(svgDefaultSize, styles.agentTrigger)} data-testid="composer-model-last">
    {modelTriggerFace(last.icon, last.name, last.effort)}
    <ChevronDown size={11} className={styles.modelTriggerChevron} aria-hidden />
  </span> : null;
}

export function ComposerModelMenu({
  panel,
  lastShown,
  disabled = false,
  triggerTitle,
  modelItems,
  selectedModel,
  modelUnknown = false,
  onModelChange,
  effortOptionsForModel,
  openRequest,
  openEffortRequest,
  registerOpenCommand,
  settingNotice,
  menuNotice,
  onOpen,
  catalogRetry,
  onManageModels,
  manageModelsNotice,
  contextThresholds,
  effortItems: allEffortItems,
  selectedEffort,
  onEffortChange,
  defaultEffort,
  pickedEffort,
  fastMode,
  onFastModeChange,
  renderFastModeHint,
  phoneActions,
}: ComposerModelMenuProps) {
  const { translate, locale } = useMessages();
  const effortItems = allEffortItems.filter(({ id }) => id.toLowerCase() !== 'default');
  const last = modelUnknown ? lastShown : undefined;

  const { modelPanelOpen, setModelPanelOpen, modelTrigger, openModelPanel, focusListOnOpen, search, setSearch } = useComposerModelMenuOpen({ onOpen, panel, disabled, registerOpenCommand, openRequest });
  const { detailCard, setPanelEl, panelEl, setRepairTarget, setKeyboardEntry, repairTarget,
    detailHoverProps, keyboardEntry } = useComposerModelRowDetail(modelPanelOpen);
  useHoldHighlightWhileScrolling(panelEl);

  // During hydration the selected id is provisional, so keep the trigger label unknown.
  const selectedModelItem = selectedModel && !modelUnknown ? modelItems.find(m => m.id === selectedModel) ?? null : null;
  const currentModelId = selectedModelItem?.aliasOf ?? selectedModelItem?.id;
  const effectiveEffortItem = effortInEffect(effortItems, selectedEffort, defaultEffort);
  const triggerEffort = selectedModelItem && !settingNotice ? composerTriggerEffort(effortItems, selectedEffort, defaultEffort) : undefined;
  function readDetailEfforts(detailItem: ComposerModelItem) {
    const detailIsSelected = detailItem.id === currentModelId;
    const targetOptions = !detailItem.disabled && !detailIsSelected && onModelChange
      ? effortOptionsForModel?.(detailItem.id) : null;
    const detailEfforts = detailIsSelected ? effortItems : targetOptions ? Object.entries(targetOptions)
      .filter(([id]) => id.toLowerCase() !== 'default')
      .map(([id, option]) => ({ id, ...option })) : undefined;
    return { detailIsSelected, detailEfforts };
  }
  // Only a level picked by the person carries over to another model.
  const effortForModelSwitch = (item: ComposerModelItem) => {
    if (item.id === currentModelId) return undefined;
    const options = effortOptionsForModel?.(item.id);
    if (!options) return undefined;
    const offered = (id: string | undefined): id is string => !!id && !!options[id] && !options[id].disabled;
    if (offered(pickedEffort)) return pickedEffort;
    const fallback = item.modelFeatures?.defaultEffortId;
    return offered(fallback) ? fallback : undefined;
  };
  const selectModel = (item: ComposerModelItem) => {
    const effort = effortForModelSwitch(item);
    if (effort === undefined) onModelChange?.(item.id);
    else onModelChange?.(item.id, effort);
  };

  const visibleModels = modelItems.filter(item => !item.hiddenFromPicker);
  const selectedRowId = selectedModelItem?.aliasOf ?? selectedModel;
  const selectedModelEntry = visibleModels.find(item => item.id === selectedRowId) ?? null;

  useComposerModelListFocus(modelPanelOpen, panelEl, focusListOnOpen, selectedRowId, modelItems.length);

  // A typed /effort opens the selected model's existing detail card, just like ArrowRight.
  // In non-list and phone layouts the same menu already exposes the thinking row directly.
  const handledEffortRequest = useRef(0);
  useEffect(() => {
    if (!openEffortRequest || handledEffortRequest.current === openEffortRequest || !panelEl || !modelPanelOpen) return;
    handledEffortRequest.current = openEffortRequest;
    if (panel.kind !== 'shown' || panel.modelRow !== 'list' || phoneActions || disabled) return;
    const option = modelOptions(panelEl).find(row => row.dataset.modelOptionId === selectedRowId);
    if (!option || !selectedRowId) return;
    focusListOnOpen.current = false;
    setKeyboardEntry(previous => previous + 1);
    detailCard.show(selectedRowId, option);
  }, [openEffortRequest, modelPanelOpen, panelEl, panel, phoneActions, disabled, selectedRowId, focusListOnOpen, setKeyboardEntry, detailCard]);

  // Before the options are read there is no menu to open, only what the control last read.
  if (panel.kind !== 'shown') return lastShownTrigger(last);

  const resetDetail = () => {
    detailCard.close();
    setRepairTarget(null);
    setKeyboardEntry(0);
  };
  const closeAfterSelection = () => {
    modelTrigger.current?.focus({ preventScroll: true });
    resetDetail();
    setModelPanelOpen(false);
  };

  const modelPanelEnd = renderModelPanelEnd(onManageModels, closeAfterSelection, translate, manageModelsNotice);

  const handleOpenChange = (next: boolean, details: ComboboxRootChangeEventDetails) => {
    // 鼠标移进悬浮卡不算「离开面板」:与 ComboboxPopover 同一条判据,❌ 一碰卡面板就关。
    if (!next && isEventInsideInteractiveLayer(details.event, panelEl)) {
      details.cancel();
      return;
    }
    if (!next) {
      resetDetail();
      if (details.reason === 'escape-key' || details.reason === 'item-press') {
        modelTrigger.current?.focus({ preventScroll: true });
      }
    }
    if (next) openModelPanel();
    else setModelPanelOpen(false);
  };
  const handleListKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return;
    const option = event.target.closest<HTMLElement>('[data-model-option-id]');
    if (!option || !event.currentTarget.contains(option)) return;
    const options = modelOptions(event.currentTarget);
    const index = options.indexOf(option);
    if (index < 0) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        options[(index + step + options.length) % options.length]?.focus();
        break;
      }
      case 'Home':
        options[0]?.focus();
        break;
      case 'End':
        options.at(-1)?.focus();
        break;
      case 'Enter':
      case ' ':
        option.click();
        break;
      case 'ArrowRight':
        if (phoneActions) return;
        setKeyboardEntry(previous => previous + 1);
        detailCard.show(option.dataset.modelOptionId!, option);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  function renderComposerModelTrigger() {
    return <Combobox.Trigger
      ref={modelTrigger}
      className={styles.agentTrigger}
      disabled={disabled}
      title={settingNotice ?? triggerTitle}
      // The accessible name changes with the model. Give selectors a stable trigger.
      data-testid="composer-model-trigger"
    >
      {modelTriggerFace(
        (selectedModelItem ?? last)?.icon,
        // 括号在这里剥掉,清单里不剥 —— 见 @@@composer-model-trigger-label。
        settingNotice
          ? `${settingNotice}: ${translate('composer.changeModel')}`
          : selectedModelItem
          ? composerModelTriggerLabel(
              selectedModelItem.name,
              modelItems.map(model => model.name)
            )
          : last
          ? last.name
          : modelUnknown
          ? <span aria-busy="true" data-unknown="" className="gg-unknown" style={UNKNOWN_MODEL_NAME} />
          : translate('composer.model'),
        triggerEffort?.name ?? last?.effort,
      )}
      <ChevronDown size={11} className={styles.modelTriggerChevron} aria-hidden />
    </Combobox.Trigger>;
  }
  function renderComposerModelRow(m: ComposerModelItem) {
    return <Combobox.Item
      key={m.id}
      value={m}
      tabIndex={-1}
      showCheck={false}
      data-model-option-id={m.id}
      data-route-repair-target={m.id === repairTarget || undefined}
      // Enabled rows use the detail card. Disabled rows also give a native reason.
      title={m.disabled ? (m.disabledReason ?? modelTitle(m, translate, locale)) : undefined}
      disabled={m.disabled}
      className={styles.modelRow}
      {...detailHoverProps(m.id)}
    >
      <span
        className={m.icon ? `${menu.menuRowIcon} ${menu.menuRowLogo}` : `${menu.menuRowIcon} ${styles.modelPanelItemIconFallback}`}
        data-slot="composer-model-icon"
        data-fallback={m.icon ? undefined : ''}
        aria-hidden="true"
      >
        {m.icon ?? <Sparkles size={14} />}
      </span>
      <span data-slot="composer-model-name" className={styles.composerRowName}>{m.name}</span>
      <span className={styles.modelPanelItemTrailing}>
        {m.tag && <span data-slot="composer-model-tag" className={menu.modelSourceTag}>{m.tag}</span>}
        {m.creditRate && <span className={styles.modelPanelItemRate} data-slot="composer-model-rate">{m.creditRate}</span>}
        <span className={menu.menuRowCheck} data-slot="composer-model-check" aria-hidden="true">
          {m.id === selectedRowId && <Check size={16} />}
        </span>
      </span>
    </Combobox.Item>;
  }
  function renderModelDetail(detailItem: ComposerModelItem, detailAnchor: HTMLElement | null, modelRow: Extract<ComposerModelPanel, { kind: 'shown' }>['modelRow']) {
    const { detailIsSelected, detailEfforts } = readDetailEfforts(detailItem);
    const detailFast = detailIsSelected ? fastMode
      : !detailItem.disabled && detailItem.modelFeatures?.fastSupported && onModelChange ? false : undefined;
    return <ModelDetail key={detailItem.id} item={detailItem} contextThresholds={contextThresholds} picker={panelEl}
          efforts={detailEfforts} effort={detailIsSelected ? effectiveEffortItem
            : detailEfforts?.find(level => level.id === detailItem.modelFeatures?.defaultEffortId)} keyboardEntry={keyboardEntry}
          onReturn={() => {
            detailAnchor?.focus({ preventScroll: true });
            detailCard.close();
            setKeyboardEntry(0);
          }}
          onContextCommit={closeAfterSelection}
          contextEffort={detailIsSelected ? undefined : effortForModelSwitch(detailItem)}
          fastControl={modelRow === 'list' && !phoneActions && detailFast !== undefined
            ? <ComposerFastMode detailRow picker={panelEl} enabled={detailFast} disabled={disabled}
                onChange={detailIsSelected ? onFastModeChange : () => {
                  closeAfterSelection();
                  onModelChange?.(detailItem.id, effortForModelSwitch(detailItem), false, true);
                }} renderHint={renderFastModeHint} />
            : undefined}
          onDisabledAction={() => {
            detailCard.close();
            setModelPanelOpen(false);
            detailItem.disabledAction?.open(() => {
              setRepairTarget(detailItem.id);
              openModelPanel();
            });
          }}
          onEffortChange={detailIsSelected && !onEffortChange ? undefined : effortId => {
            closeAfterSelection();
            if (detailIsSelected) onEffortChange?.(effortId);
            else onModelChange?.(detailItem.id, effortId, true);
          }} />;
  }

  return (
    // Keep the menu's slot addressable without introducing a toolbar flex item.
    <span data-slot="composer-model" style={{ display: 'contents' }}>
      <Combobox.Root
        items={visibleModels.filter(item => modelMatchesSearch(search, item))}
        value={selectedModelEntry}
        filter={null}
        itemToStringLabel={item => item.name}
        onValueChange={(item: ComposerModelItem | null) => {
          if (!item) return;
          selectModel(item);
          closeAfterSelection();
        }}
        open={modelPanelOpen}
        onOpenChange={handleOpenChange}
        isItemEqualToValue={(a: ComposerModelItem, b: ComposerModelItem) => a.id === b.id}
      >
        {renderComposerModelTrigger()}
        <Combobox.Content ref={setPanelEl} className={styles.modelPanelContent} side="top" align="end" sideOffset={8}
          initialFocus={false} onKeyDownCapture={handleListKey}>
          {(settingNotice || menuNotice) && (
            <div role="status" className={styles.modelSettingNotice} data-testid="composer-model-setting-notice">
              {settingNotice || menuNotice}
            </div>
          )}
          {catalogRetry && (
            <div role="status" className={styles.modelSettingNotice} title={catalogRetry.detail}>
              {catalogRetry.reason}
              <button type="button" className={styles.modelPanelFooterAction}
                onClick={() => { catalogRetry.run(); setModelPanelOpen(false); }}>{catalogRetry.label}</button>
            </div>
          )}
          {/* owner 12-04：不引导用户登录自己的账号，只配置模型。 */}
          {panel.modelRow === 'list' && <>
            <ModelSearchField models={visibleModels.length} value={search} onChange={setSearch} label={translate('composer.searchModels')} />
            <Combobox.Empty>{translate('composer.noMatchingModels')}</Combobox.Empty>
            <Combobox.List className={styles.modelPanelList} after={modelPanelEnd}>
              {renderComposerModelRow}
            </Combobox.List>
          </>}
          {/* Thinking stays outside the scrolling list and uses the harness's effort levels. */}
          <ComposerThinking effortItems={panel.modelRow === 'list' && !phoneActions ? [] : effortItems} selectedEffort={selectedEffort}
            onEffortChange={onEffortChange} defaultEffort={defaultEffort}
            fastMode={fastMode} onFastModeChange={onFastModeChange} renderFastModeHint={renderFastModeHint}
            disabled={disabled} phoneActions={phoneActions} onCommit={() => setModelPanelOpen(false)} />
        </Combobox.Content>
        <HoverCard ownPopup={panelEl} controller={detailCard} side="right" align="start" sideOffset={4 + styles.BESIDE_GAP}
          className={styles.modelDetailCard}>
          {({ activeKey, anchor }) => {
            const detailItem = modelItems.find(item => item.id === activeKey);
            return detailItem && renderModelDetail(detailItem, anchor, panel.modelRow);
          }}
        </HoverCard>
      </Combobox.Root>
    </span>
  );
}
