import type zh from '../zh-CN/accountMigration'
const en: Record<keyof typeof zh, string> = {
  enter: 'Move into an organization', leave: 'Return to personal', summary: 'Keep the same account, credits, membership, friends, chats, assistants and files.',
  retained: 'Your personal account is retained. Friends, private chats, assistants, groups, devices and files keep the same owner.',
  membership: 'Membership follows your account. It does not become team balance, and its expiry keeps running.',
  credits: 'Credits move into the team pool. Returning refunds your contribution minus your usage, capped by available team balance, at the original exchange rate.',
  sessions: 'Agents working now will stop first; you can continue with them after moving. All devices sign in again; this computer switches automatically, and other devices use your original email.',
  destination: 'Destination', newTeam: 'Create an organization and move in', resume: 'Return to {{name}}', invitation: 'Use a valid invitation', name: 'Organization name', link: 'Invitation link',
  noOriginal: 'This separate team seat has no original personal account to restore. Sign out and sign in to your personal account.',
  preview: 'Review migration', loading: 'Reading', committing: 'Moving', confirmEnter: 'Confirm move', confirmLeave: 'Confirm return', back: 'Edit', cancel: 'Cancel',
  returnSummary: 'Return {{credits}} credits to your personal account. Membership continues until {{date}}.',
  returnWithoutMembership: 'Return {{credits}} credits to your personal account. No active membership.',
  retainedShort: 'Your friends, private chats, assistants and files stay with you.',
  sessionsShort: 'Working agents stop first and can continue after moving; all devices sign in again.',
  enterAmount: '{{credits}} personal credits become ¥{{amount}} in team balance.', leaveAmount: 'Return ¥{{amount}} from the team, restoring {{credits}} personal credits.',
  expiry: 'Membership expires {{date}}, unchanged.', noMembership: 'No active personal membership.',
  settling: 'Your recently used agents are still settling usage. You can usually continue moving in about 3 minutes. Please try again shortly.',
  unavailable: 'The migration status is unavailable. Try again later.', invalidResponse: 'The migration result is incomplete. Sign in again with your original email to check your identity.',
}

export default en
