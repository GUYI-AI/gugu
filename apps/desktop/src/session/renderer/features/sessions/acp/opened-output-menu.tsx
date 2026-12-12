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
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from '@renderer/lib/ui/dropdown-menu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { openPathWithFailureToast, REVEAL_LABEL_KEY, revealPathWithFailureToast } from '@renderer/lib/local-file-actions';
import { reopenSessionOutput, sessionFilePlace } from '../stores/open-file-in-file-editor';
import { placedFile } from '@/components/chat/messageLink';

/**
 * 附件卡右边「侧边栏 ▾」那张菜单(#7193,「Open in ▾」):点整行是默认的「在侧边栏打开」
 * (对话右边并排,owner 10-15:「默认是打开在侧边栏」),这里列出全部打开方式。
 *
 * 用默认应用打开 / 在访达中显示只在会话就跑在这台电脑上时给:另一台机器上的文件这台电脑开不了,
 * ❌ 摆两条点了必失败的项。复制失败原因去敏后显示并记录。
 */
export function useOpenedOutputMenu({ projectId, sessionId }: { projectId: string; sessionId: string }): {
  commands: Pick<ChatCommands, 'outputOpenMode' | 'onOutputMenu'>;
  menu: ReactElement | null;
} {
  const { translate } = useSessionMessages();
  // 「侧边栏 ▾」在 Solid 画的行里:按同一条 Trigger 规则(再点一次就关,按它不算点外面)。
  const trigger = useExternalMenuTrigger<{ output: OpenedOutput; fromFileChange?: boolean }>();
  const { press } = trigger;

  const commands = useMemo<Pick<ChatCommands, 'outputOpenMode' | 'onOutputMenu'>>(
    () => ({
      outputOpenMode: () => translate('transcript.outputMode.choose'),
      onOutputMenu: ({ output, anchor, fromFileChange }) => press(anchor, { output, fromFileChange }),
    }),
    [translate, press]
  );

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

  if (!trigger.opened) return { commands, menu: null };
  const { value: { output, fromFileChange }, anchor } = trigger.opened;
  // An Edited row names its file as the patch did, which may be relative to the working copy.
  const place = sessionFilePlace(projectId, sessionId);
  const namedPath = openedFilePath(output);
  const file = namedPath ? placedFile(place, namedPath) : null;
  const filePath = file?.path;
  const menu = (
    <DropdownMenu open onOpenChange={trigger.onOpenChange}>
      <DropdownMenuContent anchor={anchor} align="end" data-testid="opened-output-menu">
        <DropdownMenuItem onClick={() => reopenSessionOutput(projectId, sessionId, output)}>
          {translate(fromFileChange ? 'transcript.outputMenu.openFile' : 'transcript.outputMenu.side')}
          {!fromFileChange && <DropdownMenuShortcut>{translate('transcript.outputMenu.default')}</DropdownMenuShortcut>}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {filePath ? (
          <>
            {file?.openWithApp ? (
              <DropdownMenuItem onClick={() => void openPathWithFailureToast(filePath, place.workspace)}>{translate('transcript.outputMenu.app')}</DropdownMenuItem>
            ) : null}
            {file?.reveal ? (
              <DropdownMenuItem onClick={() => void revealPathWithFailureToast(filePath)}>{translate(REVEAL_LABEL_KEY)}</DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => void copy(filePath, translate('fileTree.pathCopied'))}>{translate('session.copyPath')}</DropdownMenuItem>
          </>
        ) : output.kind === 'page' ? (
          <>
            <DropdownMenuItem onClick={() => void openInBrowser(output.url)}>{translate('transcript.outputMenu.browser')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copy(output.url, translate('transcript.outputMenu.linkCopied'))}>
              {translate('transcript.outputMenu.copyLink')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return { commands, menu };
}
