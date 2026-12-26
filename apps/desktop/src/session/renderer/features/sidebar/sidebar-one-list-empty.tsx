import { useSidebarFilters } from '@/lib/sidebarChatsBridge';
import { useEffect, useMemo } from 'react';
import { useDirectoryDevices, useLiveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory';
import { useShellIdentity } from '@/lib/shellIdentity';
import { useThisDeviceId } from '@/store/thisDevice';
import { retiredAssistantIdOf } from '@gugu/core/shared/retiredAssistant';
import { SESSION_HISTORY_IMPORT_PART } from '@renderer/features/session-history/session-history-import-part';
import { useSessionHistoryDirectories } from '@renderer/features/session-history/use-session-history';
import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source';
import { useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { LOCAL_SESSION_ENGINE_LABEL } from '@shared/core/session-import/session-import';
import { importOfferShown, listHasNoSessions } from './sidebar-one-list-empty-rule';

/** 会话历史导入那一部分的读法,只问有没有:一节就够(有几节在 matched 里)。 */
const IMPORT_PART_QUERY = { status: SESSION_HISTORY_IMPORT_PART.status, limit: 1 };
/** 只问这台电脑(导入那一部分在这台上的原件);不问 = 一台都不读。 */
const THIS_COMPUTER = [LOCAL_IMPORT_DEVICE];
const NO_MACHINE: readonly string[] = [];
/** 能从哪些工具导入(问句里点名的那几个):导入列表认得的全部引擎,❌ 另抄一份名单。 */
const IMPORTABLE_TOOLS = Object.values(LOCAL_SESSION_ENGINE_LABEL).join(' / ');

/**
 * GUYI-AI/gugu#2548 the one list, under its rows, while the list has no
 * tasks yet (mock v33 新用户) and this computer has sessions from other tools: a dashed box that opens 会话历史 at its
 * import part (owner 12-22: no lines explaining what will appear here). This computer is asked only while the list has no tasks, with the same reading
 * (useSessionHistoryDirectories on this computer, same status) as that part of the page. Collapsed, the sidebar has no room for either.
 */
export function SidebarOneListEmpty() {
  const { translate } = useSessionMessages();
  const filters = useSidebarFilters();
  const { navigate } = useNavigate();
  const { isLeftOpen } = useWorkspaceLayoutContext();
  const shell = useShellIdentity();
  const devices = useDirectoryDevices();
  const directory = useLiveDeviceSessions();
  const thisDeviceId = useThisDeviceId();
  const assistantId = retiredAssistantIdOf(shell);
  const noSessions = useMemo(
    () => listHasNoSessions(devices, directory, thisDeviceId, assistantId),
    [devices, directory, thisDeviceId, assistantId]
  );
  const importable = useSessionHistoryDirectories(IMPORT_PART_QUERY, noSessions === true ? THIS_COMPUTER : NO_MACHINE).byMachine[LOCAL_IMPORT_DEVICE];
  const readError = importable?.error ?? null;
  useEffect(() => {
    if (readError) log.error('[sidebar] reading importable sessions failed', { error: readError });
  }, [readError]);
  if (!isLeftOpen || noSessions !== true || filters.length > 0 || !importOfferShown(noSessions, importable?.page?.matched ?? null)) return null;
  return (
    <div className="px-5 pt-2 pb-4 text-xs leading-relaxed text-foreground-muted" data-sidebar-empty-hint="">
      <Button
        variant="ghost"
        className="h-auto w-full flex-col items-start rounded-md border-dashed border-border px-3 py-2 text-left text-xs leading-relaxed whitespace-normal text-foreground"
        onClick={() => navigate('session-history', SESSION_HISTORY_IMPORT_PART)}
        data-testid="sidebar-import-offer"
      >
        <span>{translate('sessionHistory.importOffer', { tools: IMPORTABLE_TOOLS })}</span>
        <span>{translate('sessionHistory.importOfferAction')}</span>
      </Button>
    </div>
  );
}
