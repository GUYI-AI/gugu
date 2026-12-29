// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PullRequest } from '@shared/core/pull-requests/pull-requests';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { setLocalePreference } from '@/i18n';
import { registerSessionLocaleResources } from '@renderer/localization/locale-store';
import { PrMergeLine } from './pr-merge-line';

vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: {} }, events: { on: () => () => {} }, onMachineEvent: () => () => {} }));
registerSessionLocaleResources();

const pr = (over: Partial<PullRequest> = {}) =>
  ({
    status: 'open',
    repositoryUrl: 'https://github.com/example/store',
    baseRefName: 'main',
    headRepositoryUrl: 'https://github.com/example/store',
    headRefName: 'refund-rate',
    author: { userName: 'sam' },
    ...over,
  }) as unknown as PullRequest;

async function text(value: PullRequest) {
  const harness = createReactHarness();
  await harness.render(createElement(PrMergeLine, { pr: value }));
  const said = harness.container.textContent ?? '';
  harness.cleanup();
  return said;
}

describe('who asks to merge what', () => {
  afterEach(() => setLocalePreference('system'));

  it("says what became of it in the app's language", async () => {
    setLocalePreference('zh-CN');
    expect(await text(pr())).toContain('请求合并');
    expect(await text(pr({ status: 'merged' }))).toContain('已合并');
    expect(await text(pr({ status: 'closed' }))).toContain('没有合并');
    setLocalePreference('en-US');
    expect(await text(pr())).toContain('wants to merge');
  });

  it('a branch whose owner is not known is named alone, ❌ ":main"', async () => {
    const said = await text(pr({ repositoryUrl: 'not a repository' }));
    expect(said).toContain('main');
    expect(said).not.toContain(':main');
  });
});
