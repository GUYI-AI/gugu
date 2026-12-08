import { registerLocaleNamespace } from '@/i18n'

const zh = {
  unnamedAgent: '未命名 Agent', unnamedMember: '未命名成员', title: '团队图', members: '成员与 Agent', activity: 'Agent 动态',
  scope: '展开成员可查看其名下的 Agent。只关联本页团队成员和当前账号已加载的可见群，不是全公司的 Agent 清单。',
  search: '按成员姓名或咕咕号搜索', clear: '清除搜索', noMembers: '还没有团队成员。',
  emptyPage: '本页暂无成员。', noResults: '没有找到匹配的成员。', noAgents: '暂未在你的可见群中关联到 Agent。',
  agentCount: '{{count}} 个 Agent', groupCount: '{{count}} 个群', openAgent: '查看 {{name}} 的群内动态',
  moreAgents: '显示更多 Agent', next: '下一页', prev: '上一页', page: '第 {{number}} 页',
  visibilityChanged: '可见范围已变化。请选择仍可查看的群。', groupSearch: '按群名搜索', groupsPage: '群列表 {{number}} / {{total}}', prevGroups: '上一批群', nextGroups: '下一批群', noGroupMatches: '没有匹配的群。', agentGone: '所选 Agent 已不在当前视图中。', groupLabel: '查看群', choose: '选择一个群', chooseHint: '选择一个群，查看其中团队 Agent 的近期活动。',
  noGroups: '本页成员暂无已关联的可见群。', unnamed: '未命名群',
  activityScope: '从这个群的近期动态中，显示与本页团队 Agent 有关的活跃时间和任务状态，不是完整历史或全局在线状态。',
  forAgent: '仅看 {{name}}', allAgents: '查看群内所有团队 Agent',
  activeEvent: '最近活跃', taskEvent: '任务状态更新', status_proposal: '提议', status_todo: '待办',
  status_running: '进行中', status_review: '待审核', status_done: '已完成', status_cancelled: '已取消',
  noEvents: '暂无可显示的动态。', refresh: '刷新动态', groupsFailed: '无法读取你可见的群。', failed: '无法读取这个群的动态。', retry: '重试', loading: '正在读取…',
}
const en: Record<keyof typeof zh | 'agentCount_one' | 'groupCount_one', string> = {
  unnamedAgent: 'Unnamed agent', unnamedMember: 'Unnamed member', title: 'Team map', members: 'People & agents', activity: 'Agent activity',
  scope: 'Expand a member to see the agents they own. Connections use visible groups loaded for your account and members on this page, not a company-wide inventory.',
  search: 'Find a member by name or Gugu ID', clear: 'Clear search', noMembers: 'No team members yet.',
  emptyPage: 'No members on this page.', noResults: 'No members match your search.', noAgents: 'No agents linked in your visible groups yet.',
  agentCount: '{{count}} agents', agentCount_one: '{{count}} agent', groupCount: '{{count}} groups', groupCount_one: '{{count}} group', openAgent: 'View group activity for {{name}}',
  moreAgents: 'Show more agents', next: 'Next page', prev: 'Previous page', page: 'Page {{number}}',
  visibilityChanged: 'Access changed. Choose a visible group to continue.', groupSearch: 'Filter by group name', groupsPage: 'Group list {{number}} of {{total}}', prevGroups: 'Previous groups', nextGroups: 'Next groups', noGroupMatches: 'No matching groups.', agentGone: 'Selected agent is no longer in this view.', groupLabel: 'Group', choose: 'Choose a group', chooseHint: 'Choose a group to see recent activity for team agents in it.',
  noGroups: 'No visible groups linked to members on this page.', unnamed: 'Unnamed group',
  activityScope: 'Recent group updates for agents on this page only. This is not a full history or global online status.',
  forAgent: 'Showing {{name}}', allAgents: 'Show all team agents in this group',
  activeEvent: 'Last active', taskEvent: 'Task updated', status_proposal: 'Proposed', status_todo: 'To do',
  status_running: 'In progress', status_review: 'In review', status_done: 'Done', status_cancelled: 'Cancelled',
  noEvents: 'No activity to show yet.', refresh: 'Refresh activity', groupsFailed: 'Could not read your visible groups.', failed: 'Could not read activity for this group.', retry: 'Retry', loading: 'Loading…',
}
registerLocaleNamespace('teamMap', { 'zh-CN': zh, 'en-US': en })
