import { registerLocaleNamespace } from '@/i18n'
const zh = {
  enter: '迁入组织', leave: '迁回个人', summary: '保留同一个账号，好友、私聊、助手和文件继续使用。',
  retained: '个人账号始终保留。好友和私聊仍是同一个人，已有助手、群、设备和文件保留原归属。',
  membership: '会员跟着账号走，不变成团队余额。会员到期时间照常计算。',
  credits: '积分转入团队池。迁回时退还本轮带入额扣本人消费后的剩余，最多退团队当时可用余额，按迁入时汇率折回积分。',
  sessions: '确认迁移时会结清本机助手的旧连接，保留原会话。所有设备会重新登录；本机自动切换，其他设备请用原邮箱登录。',
  destination: '迁入方式', newTeam: '新建组织并迁入', resume: '回到 {{name}}', invitation: '凭有效邀请迁入', name: '组织名称', link: '邀请链接',
  noOriginal: '这个组织席位由组织单独创建，没有可迁回的原个人账号。请退出后登录个人账号。',
  preview: '查看迁移确认', loading: '正在读取', committing: '正在迁移', confirmEnter: '确认迁入组织', confirmLeave: '确认迁回个人', back: '返回修改', cancel: '取消',
  enterAmount: '个人积分 {{credits}}，转入组织余额 ¥{{amount}}。', leaveAmount: '从组织退回 ¥{{amount}}，个人到账 {{credits}} 积分。',
  expiry: '会员到期时间：{{date}}，保持不变。', noMembership: '当前没有未到期的个人会员。',
  unavailable: '迁移状态暂时无法确认，请稍后重试。', invalidResponse: '迁移结果不完整，请用原邮箱重新登录查看当前身份。',
}
const en: Record<keyof typeof zh, string> = {
  enter: 'Move into an organization', leave: 'Return to personal', summary: 'Keep the same account, friends, chats, assistants and files.',
  retained: 'Your personal account is retained. Friends, private chats, assistants, groups, devices and files keep the same owner.',
  membership: 'Membership follows your account. It does not become team balance, and its expiry keeps running.',
  credits: 'Credits move into the team pool. Returning refunds your contribution minus your usage, capped by available team balance, at the original exchange rate.',
  sessions: 'Confirming settles this computer’s old assistant connections and keeps the conversations. All devices sign in again; this computer switches automatically, and other devices use your original email.',
  destination: 'Destination', newTeam: 'Create an organization and move in', resume: 'Return to {{name}}', invitation: 'Use a valid invitation', name: 'Organization name', link: 'Invitation link',
  noOriginal: 'This separate team seat has no original personal account to restore. Sign out and sign in to your personal account.',
  preview: 'Review migration', loading: 'Reading', committing: 'Moving', confirmEnter: 'Confirm move', confirmLeave: 'Confirm return', back: 'Edit', cancel: 'Cancel',
  enterAmount: '{{credits}} personal credits become ¥{{amount}} in team balance.', leaveAmount: 'Return ¥{{amount}} from the team, restoring {{credits}} personal credits.',
  expiry: 'Membership expires {{date}}, unchanged.', noMembership: 'No active personal membership.',
  unavailable: 'The migration status is unavailable. Try again later.', invalidResponse: 'The migration result is incomplete. Sign in again with your original email to check your identity.',
}
registerLocaleNamespace('accountMigration', { 'zh-CN': zh, 'en-US': en })
