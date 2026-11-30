const zh = {
  enter: '迁入组织', leave: '迁回个人', summary: '保留同一个账号，积分、会员、好友、私聊、助手和文件都跟着走。',
  retained: '个人账号始终保留。好友和私聊仍是同一个人，已有助手、群、设备和文件保留原归属。',
  membership: '会员跟着账号走，不变成团队余额。会员到期时间照常计算。',
  credits: '积分转入团队池。迁回时退还本轮带入额扣本人消费后的剩余，最多退团队当时可用余额，按迁入时汇率折回积分。',
  sessions: '正在干活的 agent 会先停下，迁完可以接着用。所有设备会重新登录；本机自动切换，其他设备请用原邮箱登录。',
  destination: '迁入方式', newTeam: '新建组织并迁入', resume: '回到 {{name}}', invitation: '凭有效邀请迁入', name: '组织名称', link: '邀请链接',
  noOriginal: '这个组织席位由组织单独创建，没有可迁回的原个人账号。请退出后登录个人账号。',
  preview: '查看迁移确认', loading: '正在读取', committing: '正在迁移', confirmEnter: '确认迁入组织', confirmLeave: '确认迁回', back: '返回修改', cancel: '取消',
  returnSummary: '退回 {{credits}} 积分到你的个人账户，会员照常到 {{date}}。',
  returnWithoutMembership: '退回 {{credits}} 积分到你的个人账户，当前没有未到期会员。',
  retainedShort: '好友、私聊、助手和文件都还在。',
  sessionsShort: '正在干活的 agent 会先停下，迁完可以接着用；所有设备会重新登录。',
  enterAmount: '个人积分 {{credits}}，转入组织余额 ¥{{amount}}。', leaveAmount: '从组织退回 ¥{{amount}}，个人到账 {{credits}} 积分。',
  expiry: '会员到期时间：{{date}}，保持不变。', noMembership: '当前没有未到期的个人会员。',
  settling: '刚用过的 agent 还在结算，通常约 3 分钟后可继续迁移。请稍后重试。',
  unavailable: '迁移状态暂时无法确认，请稍后重试。', invalidResponse: '迁移结果不完整，请用原邮箱重新登录查看当前身份。',
}

export default zh
