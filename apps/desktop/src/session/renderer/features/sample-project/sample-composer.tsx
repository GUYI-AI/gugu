import { observer } from 'mobx-react-lite';
import { useMemo } from 'react';
import { readShellIdentityBridge } from '@/lib/shellIdentity';
import { setComposerVerb } from '@/lib/composerVerbBridge';
import {
  dismissSampleProject,
  readSampleProject,
  recordSampleProjectConversion,
} from '@/lib/sampleProject';
import { forgetSampleProjectOnScreen } from '@renderer/app/screen-layout-actions';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';
import { asMounted, getProjectManagerStore, getProjectStore } from '@renderer/features/projects/stores/project-selectors';
import { composerDrafts, type ComposerHandoff } from '@renderer/features/sessions/composer-drafts';
import { composerVerbLook, sessionDispatchDraftKey } from '@renderer/features/sessions/composer-verb-tag';
import { NewSessionComposer } from '@renderer/features/sessions/new-session-composer';
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from '@renderer/features/sessions/session-composer-styles';
import { fetchAppSettingValue } from '@renderer/features/settings/app-settings-client';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { useAgentInstallationStatuses, useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { valueOf } from '@/lib/replica';
import { mountFolder } from '@/lib/groups/groupMounts';
import { chatService } from '@/lib/chat';
import { thisDeviceId } from '@/store/thisDevice';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { sessionpageLegFor } from '@shared/core/sessions/provider-selection';
import type { SampleProjectContent } from './content/types';
import { convertSampleProject, sampleConversionOf, type SampleConversionDeps, type SampleConversionFailure } from './sample-conversion';
import { whenGroupRowShown } from './sample-group-row';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

/** 示例那一框写了一半的话暂存在这一格;变成群那一刻整格挪进群里的新 Agent 框。 */
export const SAMPLE_DRAFT_KEY = 'sample-project';

/** 示例变成群之后,要等它那一行出现在左侧列表里多久(群进聊天列表)。 */
const ROW_WAIT_MS = 20_000;

/**
 * #2569 示例底下是和群里一样的新任务框(同一个 NewSessionComposer:智能体、模型、权限照新任务的默认)。
 * 还没有群,所以按发送 = 先把示例变成这个人自己的群(sample-conversion),再由群里的新 Agent 框把这一句发出去。
 * 发不了要说为什么:还没有装好的智能体、正在装;变的哪一步没成、接下来能怎么做(原因进日志);❌ 只把发送键灰掉。
 */
export const SampleComposer = observer(function SampleComposer({ ownerId, content }: { ownerId: string; content: SampleProjectContent }) {
  const { translate, locale } = useSessionMessages();
  const agentNotice = useSampleAgentNotice();
  const name = translate('projects.sample.name');
  const verb = useMemo(() => composerVerbLook('task', { label: translate('sessionDispatch.task') }), [translate]);
  const progress = sampleConversionOf(ownerId);
  const working = progress.status === 'working';
  const failure = progress.failure;
  const send = (input: InitialSessionState) => {
    if (!input.provider) return;
    const request = content.messages.find((message) => message.kind === 'task')?.text ?? '';
    const files = new Intl.ListFormat(locale, { type: 'conjunction' }).format(content.files.map((file) => file.name));
    const turn: ComposerHandoff = {
      hiddenContext: translate('projects.sample.handoffContext', { name, request, files }),
      picked: {
        provider: input.provider,
        model: input.model,
        platformModel: input.platformModel,
        effort: input.effort,
        permissionMode: input.permissionMode,
        sessionView: input.sessionView,
      },
      sendWhenReady: true,
    };
    void convertSampleProject(sampleConversionHost(ownerId, name, turn, translate), { name, files: content.files });
  };
  return (
    <div className={sessionComposerDockBandClassName} data-sample-composer="">
      <div className={sessionComposerDockedWidthClassName}>
        <NewSessionComposer
          projectId={undefined}
          draftKey={SAMPLE_DRAFT_KEY}
          verb={verb}
          placeholder={translate('projects.home.hero', { projectName: name })}
          blocked={working || agentNotice?.kind === 'installing'}
          blockReason={agentNotice?.kind === 'none' ? agentNotice.text : null}
          sendWithoutProject={send}
        />
        {working || agentNotice?.kind === 'installing' ? (
          <p className="mt-2 px-1 text-tiny text-foreground-passive" data-sample-composer-status="">
            {working ? translate('projects.sample.convert.working') : agentNotice?.text}
          </p>
        ) : failure ? (
          // 颜色走 --em-*(同 NewSessionComposer 的 blockReason):这棵子树里 --color-* 家族解析为空。
          <p role="alert" className="mt-2 px-1 text-xs text-[var(--em-foreground-destructive)]" data-sample-composer-failure={failure.kind}>
            {sampleConversionFailureLine(failure, translate)}
          </p>
        ) : null}
      </div>
    </div>
  );
});

type AgentNotice = { kind: 'none' | 'installing'; text: string } | null;

/**
 * 这台电脑上还没有一个能开任务的智能体时,框下说为什么:正在装(首次引导里选的那家在后台装着)就等它装好,
 * 一个都没有就去框下的智能体选择器里装一个。有一个装好的就不说 —— 用哪一家照新任务的默认(选择器里看得见)。
 * 装没装好还没读回来:先不说,❌ 闪一句「没有」。
 */
function useSampleAgentNotice(): AgentNotice {
  const { translate, locale } = useSessionMessages();
  const agents = valueOf(useAgents());
  const statusesReading = useAgentInstallationStatuses().reading;
  const installing = useInstallingAgents();
  if (!agents || statusesReading.state !== 'value') return null;
  const statuses = statusesReading.value;
  const usable = new Set(agents.filter((agent) => sessionpageLegFor(agent.capabilities.sessionpage, 'acp') !== null).map((agent) => agent.id));
  if (statuses.some((status) => status.status === 'available' && usable.has(status.id))) return null;
  const names = agents.filter((agent) => installing.has(agent.id)).map((agent) => agent.name);
  if (names.length > 0) {
    return { kind: 'installing', text: translate('projects.sample.convert.installing', { agents: new Intl.ListFormat(locale, { type: 'conjunction' }).format(names) }) };
  }
  return { kind: 'none', text: translate('projects.sample.convert.noAgent') };
}

/** 哪一步没成,框下那一句说接下来能怎么做;内部原因只进日志(convertSampleProject 记)。 */
function sampleConversionFailureLine(failure: SampleConversionFailure, translate: Translate): string {
  switch (failure.kind) {
    case 'no-default-directory':
      return translate('projects.sample.convert.noDirectory');
    case 'no-free-folder':
      return translate('projects.sample.convert.noFreeFolder', { name: failure.name });
    case 'create':
      return translate('projects.sample.convert.create');
    case 'files':
      return translate('projects.sample.convert.files');
    case 'group':
      return translate('projects.sample.convert.group');
    case 'row':
      return translate('projects.sample.convert.row');
    case 'record':
      return translate('projects.sample.convert.record');
    case 'open':
      return translate('projects.sample.convert.open');
  }
}

/**
 * 变成群的每一步落到哪:文件夹是这台电脑上会话引擎的一个项目(默认项目目录 + 名字),文件写进去,建群(只有自己)并把这个文件夹
 * 挂上去,这一句(连同示例的说明)挪进群里新 Agent 框的草稿,群打开在「新 Agent」上(默认文件夹就是挂上的这一个)。
 */
function sampleConversionHost(userId: string, name: string, turn: ComposerHandoff, translate: Translate): SampleConversionDeps {
  return {
    owner: userId,
    signedIn: () => readShellIdentityBridge()?.getSnapshot()?.ownerId === userId,
    readKey: () => readSampleProject(userId),
    recordProject: (projectId) => recordSampleProjectConversion(userId, { projectId }),
    recordGroup: (projectId, chatId) => recordSampleProjectConversion(userId, { projectId, chatId }),
    dismiss: () => dismissSampleProject(userId),
    // 项目已经交出去了,示例那一块不在了:框下说不了,用一条提示说(下次读键时会再删,见 use-sample-project)。
    dismissFailed: () => toast({ tier: 'error', title: translate('projects.sample.dismissFailed'), description: translate('projects.sample.dismissFailedHint') }),
    projectExists: (projectId) => getProjectManagerStore().projects.has(projectId),
    defaultDirectory: async () => (await fetchAppSettingValue('localProject')).defaultProjectsDirectory,
    pathTaken: async (path) => {
      const inspection = await rpc.projects.inspectProjectPath({ type: 'local', path });
      if (inspection.error) throw new Error(inspection.error.message);
      // 那里是个文件,也建不了文件夹:让给下一个名字(❌ 每次重试都在同一个名字上失败)。
      return inspection.isDirectory || !!inspection.isFile || !!inspection.existingProject || !!inspection.pathConflict;
    },
    createProject: async (path, name) => {
      const projectId = await getProjectManagerStore().createProject(
        { type: 'local' },
        { mode: 'pick', path, name, createDirectory: true, allowNonGit: true },
      );
      if (!projectId) throw new Error(`creating the project at ${path} did not complete`);
      return projectId;
    },
    projectFolder: async (projectId) => {
      await getProjectManagerStore().ensureMounted(projectId);
      const project = getProjectStore(projectId);
      const workspaceId = asMounted(project)?.data.repositoryWorkspaceId;
      if (!workspaceId) throw new Error(project?.error ?? `project ${projectId} did not open`);
      return workspaceId;
    },
    writeFile: async (projectId, workspaceId, name, text) => {
      const written = await rpc.workspace.files.writeFile(projectId, workspaceId, name, text);
      if (!written.success) throw new Error('message' in written.error ? written.error.message : written.error.type);
    },
    createGroup: async (projectId) => {
      const path = getProjectStore(projectId)?.data?.path;
      const deviceId = await thisDeviceId.fetch();
      if (!path || !deviceId) throw new Error(`project ${projectId} has no folder on an identified computer`);
      const { chat_id: chatId } = await chatService.createGroupChat(name, userId, []);
      await mountFolder({ deviceId, chatId, path });
      return chatId;
    },
    whenRowShown: (chatId, open) => whenGroupRowShown(chatId, open, ROW_WAIT_MS),
    // 和点它那一行一样打开群,这一句(连同示例的说明)挪进群里的新 Agent 框:默认文件夹是挂在群上的示例文件夹。
    handOff: (chatId) => {
      const draft = composerDrafts.forKey(SAMPLE_DRAFT_KEY);
      draft.setHandoff(turn);
      composerDrafts.moveToEmpty(SAMPLE_DRAFT_KEY, sessionDispatchDraftKey(chatId));
      if (composerDrafts.forKey(sessionDispatchDraftKey(chatId)) !== draft) {
        draft.setHandoff(null);
        throw new Error(`group ${chatId} already has an unsent first message`);
      }
      setComposerVerb(chatId, 'task', undefined, { name, joinable: true, inGroup: true });
      openChatOnScreen(chatId, false);
      forgetSampleProjectOnScreen();
    },
    logError: (message, error) => log.error(`[sample-project] ${message}`, { error: error instanceof Error ? error.message : String(error) }),
  };
}
