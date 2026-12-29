import { useEffect, useMemo, useRef, useState } from 'react';
import type { AcpMcpStatus } from '@gugu/session-core/acp';
import { menuGroupLabel, menuNote } from '@gugu/session-ui/styles/recipes/menu';
import { menuRowClassName, menuRowIconClassName, menuRowLabelClassName, menuSeparatorClassName } from '@/components/ui/Menu';
import { BookOpen } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { Button } from '@renderer/lib/ui/button';
import { CheckMenuFooter, CheckMenuRow } from '@renderer/lib/ui/check-menu';
import { Popover, PopoverContent, PopoverTitle } from '@renderer/lib/ui/popover';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

export interface McpSessionPanelAdapterServer {
  /** Harness configuration key, which is also the stable id sent to reload. */
  name: string;
  /** Provider-supplied status identifier; never inferred from the display name. */
  wireKey?: string;
  /** Whether this server was present in the running session. */
  enabled: boolean;
  /** Built-in product servers are visible but never part of the user toggle set. */
  readOnly?: boolean;
  /** #6387 Set when an installed extension put this program into the session. */
  extension?: { id: string; name: string };
  /**
   * 资源库 → MCP(取会话记下的送达事实):`delivered` = 送进来了;`shadowed` = 这一家自己配的这一台,咕咕列表里也有
   * 同名的、这里用的是它自己的;其余是勾了没送的原因:资源库里已删 / 这条腿收不到 / 只收 http / 和咕咕自己的撞了。
   */
  library?: 'delivered' | 'shadowed' | 'missing' | 'no-channel' | 'no-stdio' | 'collides';
  /** `collides`:撞了咕咕自己的哪一台。 */
  libraryWith?: string;
}

/** #6387 A skill an installed extension put into the session. */
export interface McpSessionPanelAdapterSkill {
  name: string;
  extension: { id: string; name: string };
}

interface McpSessionPanelAdapterProps {
  live?: AcpMcpStatus | { kind: 'loading' };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor?: HTMLElement | null;
  servers: readonly McpSessionPanelAdapterServer[];
  skills: readonly McpSessionPanelAdapterSkill[];
  toggleSupported: boolean;
  harnessName: string;
  granularity: 'per-server' | 'all-or-none';
  onApply: (enabledServerNames: string[]) => void;
}

/** Keeps the popover off the window edges; a longer list scrolls inside it. */
const VIEWPORT_MARGIN = 16;

function initialDraft(servers: readonly McpSessionPanelAdapterServer[]) {
  return Object.fromEntries(servers.filter((server) => !server.readOnly).map((server) => [server.name, server.enabled]));
}

/** 资源库那台撞了咕咕自己的同名一台时,两行同名 —— 行键带上来源。 */
function rowKey(server: McpSessionPanelAdapterServer) {
  return `${server.library ?? server.extension?.id ?? 'session'}:${server.name}`;
}

/** The agent's MCP servers as a list to choose from: the draft, why it cannot change, and the reload hand-off. */
export function McpSessionPanelAdapter({
  open,
  onOpenChange,
  anchor,
  live,
  servers,
  skills,
  toggleSupported,
  harnessName,
  granularity,
  onApply,
}: McpSessionPanelAdapterProps) {
  const { translate } = useSessionMessages();
  const [draft, setDraft] = useState<Record<string, boolean>>(() => initialDraft(servers));
  const popupRef = useRef<HTMLDivElement | null>(null);

  // Keep the composer trigger for ownership/scroll context, but place this controlled popover at
  // the viewport's centre through Base UI's virtual-anchor support. The anchor sits half the
  // popup's own height above the centre and the popup opens below it — ❌ no translate: once the
  // popup was taller than half the window, collision handling moved it and the translate then
  // pushed its top off screen.
  const viewportAnchor = useMemo(
    () => ({
      contextElement: anchor ?? undefined,
      getBoundingClientRect: () => {
        const height = popupRef.current?.offsetHeight ?? 0;
        const x = window.innerWidth / 2;
        const y = Math.max(VIEWPORT_MARGIN, (window.innerHeight - height) / 2);
        return { x, y, top: y, right: x, bottom: y, left: x, width: 0, height: 0 };
      },
    }),
    [anchor]
  );

  useEffect(() => {
    if (open) {
      setDraft(initialDraft(servers));
    }
  }, [open, servers]);

  const toggleableServers = servers.filter((server) => !server.readOnly);
  const changed = servers.some(
    (server) => !server.readOnly && (draft[server.name] ?? server.enabled) !== server.enabled
  );
  const groupMode = granularity === 'all-or-none' && toggleableServers.length > 0;
  const groupOn = toggleableServers.some((server) => draft[server.name] ?? server.enabled);
  const disabledReason = toggleSupported
    ? undefined
    : translate('mcpSession.unsupported', { harness: harnessName });
  const heading = live?.kind === 'ready'
    ? live.truncated ? 'partial' : live.servers.length === 0 ? 'empty' : null
    : live?.kind;
  const connections = live?.kind === 'ready' && live.servers.length ? live.servers : null;
  const liveNote = (server: McpSessionPanelAdapterServer) => {
    if (!connections || !server.enabled) return null;
    const key = server.wireKey;
    const matches = key === undefined ? [] : connections.filter(item => item.name === key);
    const unique = matches.length === 1 && !servers.some(other => other !== server && other.enabled && other.wireKey === key);
    const { runtimeStatus, authStatus } = unique ? matches[0] : { runtimeStatus: null, authStatus: null };
    return [
      translate(`mcpSession.runtime.${runtimeStatus ?? 'unknown'}`),
      authStatus && authStatus !== 'unknown' && authStatus !== 'unsupported' && translate(`mcpSession.auth.${authStatus}`),
    ].filter(Boolean).join(' · ');
  };

  const rowNote = (server: McpSessionPanelAdapterServer) => {
    if (server.extension) return translate('mcpSession.fromExtension', { name: server.extension.name });
    if (server.library === 'delivered') return translate('mcpSession.fromLibrary');
    if (server.library === 'missing') return translate('mcpSession.libraryMissing');
    if (server.library === 'shadowed') return translate('mcpSession.libraryShadowed', { harness: harnessName });
    if (server.library === 'no-channel') return translate('mcpSession.libraryNoChannel', { harness: harnessName });
    if (server.library === 'no-stdio') return translate('mcpSession.libraryNoStdio');
    if (server.library === 'collides') return translate('mcpSession.libraryCollides', { name: server.libraryWith ?? '' });
    if (server.readOnly) return translate(live ? 'mcpSession.live.builtIn' : 'mcpSession.builtIn');
    if (!server.enabled) return translate('mcpSession.notInThisTask');
    return null;
  };

  const apply = () => {
    if (!changed || !toggleSupported) return;
    onOpenChange(false);
    onApply(
      toggleableServers
        .filter((server) => draft[server.name] ?? server.enabled)
        .map((server) => server.name)
    );
  };

  const draftOf = (server: McpSessionPanelAdapterServer) => (server.readOnly ? server.enabled : draft[server.name] ?? server.enabled);
  const groupMixed = toggleableServers.some(draftOf) && !toggleableServers.every(draftOf);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {/* The popup takes the focus as it opens: no row is lit until a key moves to one. */}
      <PopoverContent
        ref={popupRef}
        initialFocus={popupRef}
        anchor={viewportAnchor}
        align="center"
        sideOffset={0}
        menu
        className={cn('overflow-clip outline-none', live ? 'w-[min(420px,92vw)]' : 'w-[min(340px,92vw)]')}
        data-testid="mcp-session-popover"
      >
        <PopoverTitle className={cn(menuGroupLabel, 'shrink-0 py-2')}>
          {translate('mcpSession.panelTitle')}
          {heading && <span role="status" className="ml-2">{translate(`mcpSession.live.${heading}`)}</span>}
        </PopoverTitle>
        {/* As wide as the surface, so a separator reaches its edges without scrolling sideways. */}
        <div className="-mx-1 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1" data-testid="mcp-session-list">
          <div data-testid="mcp-session-panel">
            {groupMode && (
              <CheckMenuRow
                name={translate('mcpSession.groupLabel', { harness: harnessName, count: String(toggleableServers.length) })}
                checked={groupOn && !groupMixed}
                indeterminate={groupMixed}
                disabled={!toggleSupported}
                testId="mcp-session-group-check"
                onCheckedChange={(next) =>
                  setDraft((previous) => ({
                    ...previous,
                    ...Object.fromEntries(toggleableServers.map((server) => [server.name, next])),
                  }))
                }
              />
            )}
            {servers.map((server) => (
              <div key={rowKey(server)} data-testid={`mcp-session-row-${server.name}`}>
                <CheckMenuRow
                  name={server.name}
                  note={[liveNote(server), rowNote(server)].filter(Boolean).join(' · ')}
                  checked={draftOf(server)}
                  disabled={server.readOnly || groupMode || !toggleSupported}
                  testId={server.readOnly || groupMode ? undefined : `mcp-session-check-${server.name}`}
                  onCheckedChange={(next) => setDraft((previous) => ({ ...previous, [server.name]: next }))}
                />
              </div>
            ))}
          </div>

          {toggleableServers.length === 0 && <p className={menuNote} data-testid="mcp-session-empty">{translate('mcpSession.empty')}</p>}
          {disabledReason && <p className={menuNote} data-testid="mcp-session-unsupported">{disabledReason}</p>}

          {skills.length > 0 && (
            <div data-testid="mcp-session-skills">
              <div className={menuSeparatorClassName} />
              <div className={menuGroupLabel}>{translate('mcpSession.skillsTitle')}</div>
              {skills.map((skill) => (
                <div key={`${skill.extension.id}/${skill.name}`} className={cn(menuRowClassName, 'cursor-default')} data-testid={`mcp-session-skill-${skill.name}`}>
                  <span className={menuRowIconClassName}><BookOpen aria-hidden /></span>
                  <span className={cn(menuRowLabelClassName, 'truncate')}>{skill.name}</span>
                  <span className="max-w-[55%] shrink-0 truncate text-[length:var(--font-caption)] text-[var(--menu-icon)]">
                    {translate('mcpSession.fromExtension', { name: skill.extension.name })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <CheckMenuFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {translate('common.cancel')}
          </Button>
          <Button size="sm" disabled={!changed || !toggleSupported} data-testid="mcp-session-apply" onClick={apply}>
            {translate('mcpSession.apply')}
          </Button>
        </CheckMenuFooter>
      </PopoverContent>
    </Popover>
  );
}
