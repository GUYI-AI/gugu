import { hostLocaleStore } from '@gugu/edition-api/main'

const catalogs = {
  zh: {
    paymentTitle: '团队积分充值',
    monthlyCap: '你本月的团队积分额度已用完，仅暂停你的 AI 使用，其他成员不受影响。请联系管理员调高上限。',
    creditsOut: '团队积分已用完，所有成员暂时无法使用 AI。请联系管理员充值。',
  },
  en: {
    paymentTitle: 'Team credit payment',
    monthlyCap: 'You have used your monthly team credit limit. Only your AI use is paused; other members are not affected. Ask an administrator to raise your limit.',
    creditsOut: 'Team credits have run out. AI use is paused for everyone. Ask an administrator to top up.',
  },
}

export const teamHostCopy = () => catalogs[hostLocaleStore().current() === 'zh-CN' ? 'zh' : 'en']
