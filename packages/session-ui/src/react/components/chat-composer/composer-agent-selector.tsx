/**
 * Agent（harness）选择器 —— 底排右组里排在模型触发器**前面**的那颗。
 *
 * 从 `index.tsx` 拆出来（#4981 A1，理由见 `composer-options.ts` 顶部）。整段原样搬运：
 * `data-testid="composer-agent-trigger"` / `composer-agent-option-*` / `composer-agent-search`
 * 都是既有测试的锚点，一个字符都没动。
 *
 * ⚠️ 顺序是 owner 指定的：先 Harness 后模型。❌ 不把 agent 并进模型触发器的图标里 ——
 * 咕咕要 Harness 先被显式选出来。
 */
import { Button } from '@session-ui/react/primitives/button';

import type React from 'react';
import { useState } from 'react';
import { Combobox } from '@session-ui/react/primitives/combobox/combobox';
import * as styles from './chat-composer.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { cx } from '@session-ui/styles/utilities/cx';
import { svgDefaultSize } from '@session-ui/styles/effects/svg-helpers.css';
import { menuShowsSearch } from '@session-ui/react/primitives/menu-search-rule';
import type { ComposerAgentOption } from './composer-options';

/**
 * 智能体名单还在路上(典型:问的是另一台机器,要跨云往返)时,这一格画一枚不可点的「正在读取」占位 ——
 * ❌ 不让这一格凭空消失,用户会以为这台机器上什么都开不了。
 */
/** The agent trigger's place while the list or the selection is not read: an icon and a name wide (@@@unknown-slot). */
export function ComposerAgentLoading({ title, lastShown }: { title: string; lastShown?: { name: string; icon?: React.ReactNode } }) {
  return (
    <span role="status" aria-busy="true" className={cx(svgDefaultSize, styles.agentTrigger)} data-testid="composer-agent-loading" title={title}>
      {lastShown ? <>
        {lastShown.icon}
        {/* The first word, as the selector's own trigger reads. */}
        <span className={styles.agentTriggerLabel}>{lastShown.name.split(' ')[0]}</span>
      </> : <span data-unknown="" className="gg-unknown" style={{
        display: 'inline-block', width: '6.5em', height: '1lh', verticalAlign: 'top',
        borderRadius: 'var(--radius-control)', background: 'var(--muted)',
      }} />}
    </span>
  );
}

interface AgentGroup {
  label: string;
  items: ComposerAgentOption[];
}

export function buildAgentGroups(options: ComposerAgentOption[]): AgentGroup[] {
  const grouped = new Map<string, ComposerAgentOption[]>();
  for (const opt of options) {
    const label = opt.groupLabel ?? '';
    const existing = grouped.get(label);
    if (existing) {
      existing.push(opt);
    } else {
      grouped.set(label, [opt]);
    }
  }
  return Array.from(grouped.entries()).map(([label, items]) => ({ label, items }));
}

export interface ComposerAgentSelectorProps {
  options: ComposerAgentOption[];
  selectedId?: string;
  onSelect: (agentId: string) => void;
  onAction?: (agentId: string) => void;
  locked?: boolean;
  disabled?: boolean;
  label: string;
  searchPlaceholder: string;
  lockedLabel?: string;
  optionTestIdPrefix?: string;
  searchTestId?: string;
  popupZIndex?: React.CSSProperties['zIndex'];
}

export function ComposerAgentSelector({
  options,
  selectedId,
  onSelect,
  onAction,
  locked = false,
  disabled = false,
  label,
  searchPlaceholder,
  lockedLabel,
  optionTestIdPrefix,
  searchTestId,
  popupZIndex,
}: ComposerAgentSelectorProps) {
  const [open, setOpen] = useState(false);
  const selected = selectedId ? (options.find((o) => o.id === selectedId) ?? null) : null;
  const groups = buildAgentGroups(options);
  const isDisabled = disabled || locked;

  const triggerLabel = locked ? (lockedLabel ?? selected?.name ?? label) : (selected?.name ?? label);

  // When locked or session closed, show a static disabled icon button.
  if (isDisabled) {
    return (
      <Button
        variant="ghost"
        size="sm"
        icon
        disabled
        data-composer-locked-agent={locked ? '' : undefined}
        className={locked ? styles.agentLockedIndicator : undefined}
        aria-label={triggerLabel}
        title={triggerLabel}
      >
        {selected?.icon ?? <span style={{ width: '0.875rem', height: '0.875rem' }} />}
      </Button>
    );
  }

  return (
    <Combobox.Root
      // @@@task-fusion (#2802) — `items` 必须传:Combobox 的 `filter` 只作用于**它自己持有的
      // items**。从前这里不传 items、自己 `groups.map` 手写列表,于是「Search agents」框能打字
      // 但一行都不过滤(owner 实遇;实测打 grok 仍是 34 行)。设置页那套选择器一直传 items +
      // Collection,所以那边搜得动 —— 这里跟它对齐。
      items={groups}
      value={selected ?? null}
      onValueChange={(item: ComposerAgentOption | null) => {
        if (!item || item.disabled) return;
        // Install leaves the picker, not the draft or selected agent underneath it.
        if (item.action) {
          if (onAction) { setOpen(false); onAction(item.id); }
          return;
        }
        onSelect(item.id);
        setOpen(false);
      }}
      open={open}
      onOpenChange={(next) => setOpen(next)}
      isItemEqualToValue={(a: ComposerAgentOption, b: ComposerAgentOption) => a.id === b.id}
      filter={(item: ComposerAgentOption, query: string) =>
        item.name.toLowerCase().includes(query.toLowerCase())
      }
      autoHighlight
    >
      <Combobox.Trigger
        aria-label={label}
        title={triggerLabel}
        className={styles.agentTrigger}
        data-testid="composer-agent-trigger"
      >
        {/* 无图标 agent(如未选态「智能体」)兜底空占位,与 :456 锁定态一致 —— ❌ 灰底占位块
            (owner 真机反馈灰点难看);图标列宽度仍预留,切换有/无图标 agent 时标签不跳。 */}
        {selected?.icon ?? <span style={{ width: '0.875rem', height: '0.875rem' }} />}
        {/* 触发器只显示第一个词(如 'Claude Code' → 'Claude')保持紧凑 —— 大家都认得;
            完整名仍在下拉列表与 hover tooltip(triggerLabel)里。 */}
        <span className={styles.agentTriggerLabel}>
          {selected ? selected.name.split(' ')[0] : label}
        </span>
      </Combobox.Trigger>
      {/* 宽度是量出来的,不是拍脑袋:没装的行末尾有个「安装」动作,它静息时 opacity 0(见
          agentRowAction),但**仍然占布局宽度** —— 只加到 11.75rem 时最长的名字还差 34px,
          「Command Code」又被截成「Comman…」。14.5rem 才放得下「名字 + 那条不可见的动作留白」。
          名字后面若还挂着常驻的「Beta」标(#6335),同一行再多出标签那一截(约 2.75rem),
          不加宽就轮到「Antigravity」被截成「Antigr…」—— 所以按清单里有没有标来定宽。 */}
      <Combobox.Content
        style={{ minWidth: options.some((o) => o.badge) ? '17.25rem' : '14.5rem' }}
        positionerStyle={popupZIndex === undefined ? undefined : { zIndex: popupZIndex }}
      >
        {/* The menu's search field, with its magnifier (@@@one-menu-look), from the 11th choice up (@@@menu-long-list). */}
        {menuShowsSearch(options.length) && <Combobox.Input
          aria-label={searchPlaceholder}
          data-testid={searchTestId}
          placeholder={searchPlaceholder}
        />}
        <Combobox.List>
          {(group: AgentGroup) => (
            <Combobox.Group key={group.label} items={group.items} label={group.label}>
              <Combobox.Collection>
                {(item: ComposerAgentOption) => (
                  <Combobox.Item
                    key={item.id}
                    value={item}
                    disabled={item.disabled}
                    data-testid={optionTestIdPrefix ? `${optionTestIdPrefix}-${item.id}` : undefined}
                  >
                    {/* The menu's row (@@@one-menu-look): icon slot, then the name. */}
                    {item.icon && <span className={`${menu.menuRowIcon} ${menu.menuRowLogo}`}>{item.icon}</span>}
                    <span className={styles.composerRowName}>{item.name}</span>
                    {item.badge && <span className={styles.agentRowBadge}>{item.badge}</span>}
                    {/* 行动作(目前只有「安装」)。静息时不显示 —— 32 行各挂一枚同样的标签是
                        噪声;指到哪行、或那行正在安装,才把它显出来。 */}
                    {item.action && (
                      <span className={styles.agentRowAction} data-busy={item.action.busy || undefined}>
                        {item.action.busy ? item.action.busyLabel : item.action.label}
                      </span>
                    )}
                  </Combobox.Item>
                )}
              </Combobox.Collection>
            </Combobox.Group>
          )}
        </Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
  );
}
