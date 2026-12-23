import type { SharedEdition } from '@gugu/edition-api/contract/shared'
import { teamAccountTokenHint } from './wire/team-account-claims'
import { isTeamInvitationLink } from './wire/team-invitation-link'
import { withTeamPublish } from './wire/team-realtime'

/** The team edition. Still the default while its code moves in here; it leaves this repository afterwards. */
export const edition: SharedEdition = {
  sessionCopy: {
    'zh-CN': {
      'humanDm.friendshipRequired': '当前无法私聊，双方需为好友或同一团队的在职成员',
      'transcript.allowanceReached': '你本月的团队积分额度已用完，仅暂停你的 AI 使用，其他成员不受影响。请联系管理员调高上限。',
      'transcript.sharedCreditsExhausted': '团队积分已用完，所有成员暂时无法使用 AI。请联系管理员充值。',
    },
    'en-US': {
      'humanDm.friendshipRequired': 'You can’t message this person right now. You need to be friends or active members of the same team.',
      'transcript.allowanceReached': 'You have used your monthly team credit limit. Only your AI use is paused; other members are not affected. Ask an administrator to raise your limit.',
      'transcript.sharedCreditsExhausted': 'Team credits have run out. AI use is paused for everyone. Ask an administrator to top up.',
    },
  },
  accountKind(metadata) {
    const kind = metadata?.gugu_account_kind
    if (kind === undefined || kind === null || kind === 'personal') return 'personal'
    return kind === 'team_member' || kind === 'team_login_anchor' ? kind : 'unknown'
  },
  accountTokenKind(accessToken) {
    const hint = teamAccountTokenHint(accessToken)
    return hint === 'team' ? 'managed' : hint
  },
  isAccountLink: isTeamInvitationLink,
  wrapDataClient: withTeamPublish,
}
