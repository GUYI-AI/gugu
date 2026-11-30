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
  sessionsShort: 'Agents stop first. This computer switches automatically; use the same email to sign in on other computers.',
  enterAmount: '{{credits}} personal credits become ¥{{amount}} in team balance.', leaveAmount: 'Return ¥{{amount}} from the team, restoring {{credits}} personal credits.',
  expiry: 'Membership expires {{date}}, unchanged.', noMembership: 'No active personal membership.',
  settling: 'Agent usage has ended and is settling. This usually takes about 3 minutes. Check settlement, then review the move again.',
  activeElsewhere: 'These agents have not stopped, so the account cannot switch. Waiting alone will not stop them.',
  notStopped: 'Not stopped', awaitingSettlement: 'Awaiting settlement', unknownDevice: 'Computer not identified', unknownAgent: 'Original agent',
  stopOthers: 'Stop agents on other computers', stopping: 'Stopping',
  stopWarning: 'This interrupts their current work and keeps the original sessions and history. Continue them after switching.',
  stopFailed: 'Could not confirm that {{agent}} on “{{device}}” stopped. Stop it or quit Gugu there, then check settlement.',
  identifyLocal: 'This computer has not been identified yet. Reopen this dialog before stopping agents on other computers.',
  checkSettlement: 'Check settlement', readyAgain: 'No unsettled tasks remain. Review the updated amount before confirming.',
  reloginDevices: 'After switching, sign in with the same email on “{{devices}}” to continue the original agents.',
  unavailable: 'The migration status is unavailable. Try again later.', invalidResponse: 'The migration result is incomplete. Sign in again with your original email to check your identity.',
}

export default en
