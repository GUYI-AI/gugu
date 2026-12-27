import { registerLocaleNamespace } from '@/i18n/runtime'

registerLocaleNamespace('mobileRoomControls', {
  'zh-CN': { topics: '话题', loadingTopics: '正在读取话题', topicsFailed: '暂时无法读取话题', agents: '智能体', noAgents: '群里暂无智能体', loading: '正在读取智能体', failed: '暂时无法读取群里的智能体', retry: '重试', close: '关闭', closeTopic: '关闭话题', backToSource: '返回来源对话' },
  'en-US': { topics: 'Topics', loadingTopics: 'Reading topics', topicsFailed: 'Could not read the topics', agents: 'Agents', noAgents: 'No Agents in this room', loading: 'Reading Agents', failed: 'Could not read this room’s Agents', retry: 'Retry', close: 'Close', closeTopic: 'Close topic', backToSource: 'Back to the source conversation' },
})
