import { useState } from 'react';
import { readChatSummary } from '@/lib/chatSummariesBridge';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb } from '@/lib/composerVerbBridge';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AgentDispatchTray } from './agent-creation-block';
import { ComposerBirthGroupChip } from './composer-context-tray';
import { composerDrafts } from './composer-drafts';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { cancelComposerVerb, composerVerbLook, sessionDispatchDraftKey } from './composer-verb-tag';

/**
 * gugu-dev#181「派任务」:对话块的输入框选了「新任务」(composerVerbBridge)时,换上来的就是这个框 —— 与新建会话页
 * 同一套电脑 · 文件夹选择 + NewSessionComposer(AgentDispatchTray),❌ 另一条建会话的路。发出去的那句话由宿主落成这个
 * 对话里的一张 Agent 卡(agentCardChatId),结果回这里;建完人留在原处、框还原成发消息。
 * 托盘是 电脑 · 文件夹 · 群名;群和它的话题里派的(`inGroup`)给出我挂在这个群上的文件夹。`joinChat` = 这个 agent 进群
 * (群里派的;私聊里 agent 进不去,卡留在私聊、结果回它自己的会话)。
 */
export function SessionDispatchComposer({
  chatId,
  chatName,
  joinChat = false,
  inGroup = joinChat,
  verbKey = chatId,
  onSessionCreated,
}: {
  chatId: string;
  /** 群名(托盘上那一格);`joinChat` 时要。 */
  chatName?: string;
  joinChat?: boolean;
  /** #2599 这是一个群或它的一个话题(话题里派的 agent 不进群,但同样住在这个群)。缺省 = `joinChat`。 */
  inGroup?: boolean;
  /** 这个词记在 composerVerbBridge 的哪一格;缺省 = 这个对话(没有群的会话里选的记在那条会话上,卡落它的私聊)。 */
  verbKey?: string;
  /** 建好之后(框已还原):会话里派的,新会话拼到右边。 */
  onSessionCreated?: (result: { projectId: string; sessionId: string }) => void;
}) {
  const { translate } = useSessionMessages();
  // #2548 the chip reads 「新智能体」, as the composer button that opened this box (mock v33 派智能体); the box asks
  // 「新智能体要做什么？」 (already says it is a new one, so no per-caller wording) and the group chip reads 「加入：群名」.
  const draftKey = sessionDispatchDraftKey(verbKey);
  // 选词那一刻框里写着的话跟过来:要在 NewSessionComposer 挂上(读草稿)之前放好。
  useState(() => {
    const carried = takeComposerCarry(verbKey);
    if (carried) composerDrafts.set(draftKey, carried);
    return null;
  });
  // A topic's folders are its group's.
  const groupId = inGroup ? readChatSummary(chatId)?.sourceChatId ?? chatId : null;
  return (
    <div data-testid="session-dispatch-composer" data-chat-id={chatId}>
      <AgentDispatchTray
        chatId={chatId}
        groupId={groupId}
        draftKey={draftKey}
        trailing={joinChat && chatName ? <ComposerBirthGroupChip name={chatName} /> : null}
        composer={{
          placeholder: translate('sessionDispatch.placeholderAgent'),
          verb: composerVerbLook('task', { label: translate('sessionDispatch.agent'), onCancel: () => cancelComposerVerb(verbKey, draftKey), testId: 'task-dispatch' }),
          agentCardChatId: chatId,
          birthChatId: joinChat ? chatId : undefined,
        }}
        onCreated={(result) => {
          setComposerVerb(verbKey, null);
          onSessionCreated?.(result);
        }}
      />
    </div>
  );
}

/**
 * 对话底下那一格:输入框选了「新任务」就摆新任务的框,没选 = 什么都不摆(对话自己的框在)。
 * 对话块放这一个,与 InputArea 收起自己是同一个读数(useComposerVerb)。
 */
export function ComposerVerbDock({ chatId }: { chatId: string }) {
  const verb = useComposerVerb(chatId);
  if (!verb) return null;
  // 群名、派出去的 agent 进不进得了这个对话,由选词的那个输入框记下(composerVerbBridge)。
  const chat = readComposerVerbChat(chatId);
  return (
    <div className={sessionComposerDockBandClassName}>
      <div className={sessionComposerDockedWidthClassName}>
        <SessionDispatchComposer chatId={chatId} chatName={chat?.name} joinChat={chat?.joinable} inGroup={chat?.inGroup} />
      </div>
    </div>
  );
}
