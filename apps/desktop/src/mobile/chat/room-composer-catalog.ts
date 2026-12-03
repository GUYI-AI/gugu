import { registerLocaleNamespace } from '@/i18n/runtime'

registerLocaleNamespace('mobileRoomControls', {
  'zh-CN': { topics: '话题', pinTopic: '置顶话题 {{name}}', unpinTopic: '取消置顶话题 {{name}}', loadingTopics: '正在读取话题', agents: 'Agent', main: '群聊', noAgents: '群里暂无 Agent', openSession: '进入 Agent 对话', openProfile: '查看资料', loading: '正在读取 Agent', failed: '暂时无法读取群里的 Agent', retry: '重试' },
  'en-US': { topics: 'Topics', pinTopic: 'Pin topic {{name}}', unpinTopic: 'Unpin topic {{name}}', loadingTopics: 'Reading topics', agents: 'Agents', main: 'Group chat', noAgents: 'No Agents in this room', openSession: 'Open agent conversation', openProfile: 'View profile', loading: 'Reading Agents', failed: 'Could not read this room’s Agents', retry: 'Retry' },
})
