import { describe, expect, it } from 'vitest';
import { composerPlaceholder, composerSubmitState, optionItems, selectedAgentView } from './chat-composer-derive';

const translate = (key: string) => `<${key}>`;
const submit = (over: Partial<Parameters<typeof composerSubmitState>[0]> = {}) => composerSubmitState({
  hasText: false, attachmentCount: 0, hostCanSubmit: undefined, phoneActions: undefined, phoneSubmitting: false,
  submitsWhileWorking: false, isWorking: false, stoppable: true, ...over,
});

describe('optionItems', () => {
  it('turns { id: option } into the menu list, ids first, in record order', () => {
    expect(optionItems({ a: { name: 'A' }, b: { name: 'B', description: 'd' } }))
      .toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'B', description: 'd' }]);
  });
  it('has no items without options', () => {
    expect(optionItems(null)).toEqual([]);
    expect(optionItems(undefined)).toEqual([]);
  });
});

describe('selectedAgentView', () => {
  const agents = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] as Parameters<typeof selectedAgentView>[0];
  it('names the selected agent', () => {
    expect(selectedAgentView(agents, 'codex', false, false)).toEqual({ item: agents![1], title: 'Codex' });
  });
  it('says why a locked agent cannot change, unless the lock is hidden', () => {
    expect(selectedAgentView(agents, 'claude', true, false).title).toBe('Claude: the agent cannot be changed after a conversation starts');
    expect(selectedAgentView(agents, 'claude', true, true).title).toBe('Claude');
  });
  it('has nothing for no selection, an unknown id or no options', () => {
    expect(selectedAgentView(agents, undefined, false, false)).toEqual({ item: null, title: undefined });
    expect(selectedAgentView(agents, 'gone', false, false)).toEqual({ item: null, title: undefined });
    expect(selectedAgentView(null, 'claude', false, false)).toEqual({ item: null, title: undefined });
  });
});

describe('composerSubmitState', () => {
  it('desktop: Send is enabled by default, even before anything is typed', () => {
    expect(submit()).toMatchObject({ hasContent: false, canSubmit: true, showStop: false });
  });
  it('an attachment alone is content', () => {
    expect(submit({ attachmentCount: 1 }).hasContent).toBe(true);
  });
  it('the host can veto Send', () => {
    expect(submit({ hasText: true, hostCanSubmit: false }).canSubmit).toBe(false);
  });
  it('phone: Send needs content and no submit in flight', () => {
    expect(submit({ phoneActions: true }).canSubmit).toBe(false);
    expect(submit({ phoneActions: true, hasText: true }).canSubmit).toBe(true);
    expect(submit({ phoneActions: true, hasText: true, phoneSubmitting: true }).canSubmit).toBe(false);
  });
  it('the phone chat slot only offers Attach for an empty, idle draft', () => {
    const phone = { phoneActions: true };
    expect(submit(phone).showPhoneAttach).toBe(true);
    expect(submit({ ...phone, hasText: true }).showPhoneAttach).toBe(false);
    expect(submit({ ...phone, attachmentCount: 1 }).showPhoneAttach).toBe(false);
    expect(submit({ ...phone, hasText: true, phoneCommittedText: false }).showPhoneAttach).toBe(true);
    expect(submit({ ...phone, hasText: false, phoneCommittedText: true }).showPhoneAttach).toBe(false);
    expect(submit({ ...phone, phoneSubmitting: true }).showPhoneAttach).toBe(false);
    expect(submit({ ...phone, isWorking: true }).showPhoneAttach).toBe(false);
    expect(submit()).toMatchObject({ showPhoneAttach: false });
  });
  it('a host that cannot queue keeps Stop for the whole run', () => {
    expect(submit({ isWorking: true, hasText: true }).showStop).toBe(true);
  });
  it('a host that queues swaps Stop for Send once there is something to send', () => {
    expect(submit({ isWorking: true, submitsWhileWorking: true }).showStop).toBe(true);
    expect(submit({ isWorking: true, submitsWhileWorking: true, hasText: true }).showStop).toBe(false);
    expect(submit({ isWorking: true, phoneActions: true, phoneSubmitting: true }).showStop).toBe(false);
  });
  it('no Stop while idle', () => {
    expect(submit({ isWorking: undefined }).showStop).toBeUndefined();
    // Occupied but with nothing a stop reaches (an input still on its way): no stop, Send stays.
    expect(submit({ isWorking: true, stoppable: false }).showStop).toBe(false);
    expect(submit({ isWorking: true, submitsWhileWorking: true, stoppable: false }).showStop).toBe(false);
  });
});

describe('composerPlaceholder', () => {
  const base = { disabled: false, disabledPlaceholder: undefined, isWorking: false, placeholder: undefined };
  it('a closed session wins, with the host text first', () => {
    expect(composerPlaceholder({ ...base, disabled: true, isWorking: true }, translate)).toBe('<composer.sessionClosed>');
    expect(composerPlaceholder({ ...base, disabled: true, disabledPlaceholder: 'Read only' }, translate)).toBe('Read only');
  });
  it('a running agent asks for a follow-up, over the host text', () => {
    expect(composerPlaceholder({ ...base, isWorking: true, placeholder: 'Ask' }, translate)).toBe('<composer.followUpPlaceholder>');
  });
  it('keeps the first-message hint while binding an empty agent, without masking a closed session', () => {
    const starting = { ...base, isWorking: true, workingPlaceholder: '输入消息' };
    expect(composerPlaceholder(starting, translate)).toBe('输入消息');
    expect(composerPlaceholder({ ...starting, disabled: true }, translate)).toBe('<composer.sessionClosed>');
  });
  it('otherwise the host text, then the default', () => {
    expect(composerPlaceholder({ ...base, placeholder: 'Ask' }, translate)).toBe('Ask');
    expect(composerPlaceholder(base, translate)).toBe('<composer.messagePlaceholder>');
  });
});
