import { safeFailureLine } from '../gugu-reason';
import { useCallback, useMemo, type ReactElement } from 'react';
import { useExternalMenuTrigger } from '@/components/ui/externalMenuTrigger';
import type { OpenedOutput } from '@gugu/session-chat-ui';
import { openedFilePath } from '@gugu/session-chat-ui/opened-outputs';
import type { ChatCommands } from '@renderer/lib/chat/chat-transcript';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@renderer/lib/ui/dropdown-menu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { openPathWithFailureToast, revealPathWithFailureToast } from '@renderer/lib/local-file-actions';
import { useTranslation } from 'react-i18next';
import { messageActionItems } from '@/components/chat/messageActionItems';
import { sessionFilePlace } from '../stores/open-file-in-file-editor';
import { placedFile, useLinkHome } from '@/components/chat/messageLink';

/**
 * 附件卡右边「打开方式 ▾」那张菜单(#7193,「Open in ▾」):点整行就是打开(在侧边栏,owner 10-15),这里只放单击做不到的事。
 *
 * 它出的行就是消息里同一个文件 / 网页链接的那几行(`messageActionItems` about 'link',@@@menu-target),只是外壳是这张下拉;
 * 用默认应用打开 / 在访达中显示照 `placedFile` 只在这台电脑能做时给,❌ 摆点了必失败的项。复制失败原因去敏后显示并记录。
 * 只剩一行时(别的电脑上的会话、家目录和工作区之外的文件:只有「复制路径」)钮就是那一行:同一份字,点了直接做,❌ 弹一项的菜单。
 */
export function useOpenedOutputMenu({ projectId, sessionId }: { projectId: string; sessionId: string }): {
  commands: Pick<ChatCommands, 'outputOpenMode' | 'onOutputMenu'>;
  menu: ReactElement | null;
} {
  const { translate } = useSessionMessages();
  const { t } = useTranslation('messaging');
  // 「打开方式 ▾」在 Solid 画的行里:按同一条 Trigger 规则(再点一次就关,按它不算点外面)。
  const trigger = useExternalMenuTrigger<{ output: OpenedOutput }>();
  const { press } = trigger;
  // Which rows a file in home gets waits for home: the button is drawn again once it is read.
  const homeRead = useLinkHome();

  const copy = useCallback(
    async (text: string, done: string) => {
      try {
        await rpc.app.clipboardWriteText(text);
        toast({ title: done });
      } catch (error) {
        log.error({ error }, 'opened-output copy failed');
        toast({ title: translate('session.copyFailed'), description: safeFailureLine(String((error as Error)?.message ?? error)), variant: 'destructive' });
      }
    },
    [translate]
  );

  const openInBrowser = useCallback(async (url: string) => {
    const result = await rpc.app.openExternal(url).catch((error: unknown) => ({ success: false as const, error }));
    if (result && 'success' in result && !result.success) log.error({ error: result.error, url }, 'opened-output openExternal failed');
  }, []);

  const rowsOf = useCallback((output: OpenedOutput) => {
    // An Edited row names its file as the patch did, which may be relative to the working copy.
    const place = sessionFilePlace(projectId, sessionId);
    const namedPath = openedFilePath(output);
    const file = namedPath ? placedFile(place, namedPath) : null;
    const page = !file && output.kind === 'page' ? output.url : null;
    return messageActionItems({
      about: 'link', isRetracted: false, content: null, linkKind: file ? 'path' : page ? 'web' : 'other',
      ...(file ? {
        ...(file.openWithApp ? { onOpenLinkWithApp: () => void openPathWithFailureToast(file.path, place.workspace) } : {}),
        ...(file.reveal ? { onRevealLink: () => void revealPathWithFailureToast(file.path) } : {}),
        onCopyLink: () => void copy(file.path, translate('fileTree.pathCopied')),
      } : {}),
      ...(page ? { onOpenLinkSystem: () => void openInBrowser(page), onCopyLink: () => void copy(page, translate('transcript.outputMenu.linkCopied')) } : {}),
    }, t);
  // homeRead: `placedFile` reads home once it is known; the rows follow it.
  }, [projectId, sessionId, copy, openInBrowser, translate, t, homeRead]);

  const commands = useMemo<Pick<ChatCommands, 'outputOpenMode' | 'onOutputMenu'>>(
    () => ({
      outputOpenMode: (output) => {
        const rows = rowsOf(output);
        if (rows.length === 0) return null;
        return rows.length === 1 ? { label: rows[0]!.label, menu: false } : { label: translate('transcript.outputMode.choose'), menu: true };
      },
      onOutputMenu: ({ output, anchor }) => {
        const rows = rowsOf(output);
        if (rows.length === 1) rows[0]!.onSelect?.();
        else press(anchor, { output });
      },
    }),
    [rowsOf, translate, press]
  );

  if (!trigger.opened) return { commands, menu: null };
  const { value: { output }, anchor } = trigger.opened;
  const rows = rowsOf(output);
  const menu = (
    <DropdownMenu open onOpenChange={trigger.onOpenChange}>
      <DropdownMenuContent anchor={anchor} align="end" data-testid="opened-output-menu">
        {rows.map((item) => <DropdownMenuItem key={item.key} onClick={item.onSelect}>{item.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return { commands, menu };
}
