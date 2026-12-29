// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { followRendererSession } from '@/lib/replica';
import { readCallSettings, takeSharedCallSettings, updateCallSettings } from './call-settings';

afterEach(() => localStorage.clear());

const shown = (account: string) => { followRendererSession('SIGNED_IN', account); takeSharedCallSettings(account); return readCallSettings().prompt; };

it('the words of a call are the account’s that wrote them; the ones all accounts had go to the first one shown', () => {
  const unset = shown('call-c');
  localStorage.setItem('gugu.agentVoiceCall.settings', JSON.stringify({ greetOnConnect: true, prompt: 'from before', singlePrompt: '' }));
  expect(shown('call-a')).toBe('from before');
  expect(shown('call-b')).toBe(unset);
  updateCallSettings({ prompt: 'b’s' });
  expect(shown('call-a')).toBe('from before');
  expect(shown('call-b')).toBe('b’s');
});
