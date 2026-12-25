/** @jsxImportSource solid-js */
import { expect, it, vi } from 'vitest';
import type { TurnOutcomeItem } from '@session-chat/model';
import { turnOutcomeUnitDef } from '@session-chat/components/rows/turn-outcome/turn-outcome.def';
import { isCreditExhaustion } from '@gugu/session-core/session-record/credit-exhaustion';
import { makeContractCtx, renderAndMeasureUnit } from './contract';

const said = '咕咕积分用完了。充值后再发一次，或等下个周期额度刷新。';
const item: TurnOutcomeItem = { kind: 'turn-outcome', id: 'credit-turn:outcome', turnId: 'credit-turn', prompt: 'hello',
  outcome: { kind: 'error', reason: 'prompt_failed', said, detail: `{"error":{"message":"${said}","code":"credits_exhausted"}}\ncode=-32603` } };

it.each([288, 328, 360, 390, 800])('is the failure line with the gateway’s own words and one Top up action at %spx', async width => {
  const recharge = vi.fn();
  const result = await renderAndMeasureUnit(turnOutcomeUnitDef, item, makeContractCtx({ width }), host => {
    expect(host.querySelector('[data-slot="turn-outcome-reason"]')?.textContent).toBe(said);
    expect(host.querySelector('[role="alert"] [data-slot="turn-outcome-rule"]')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('[data-slot="credit-recharge"]')!.click();
    expect(recharge).toHaveBeenCalledOnce();
    expect(host.scrollWidth).toBeLessThanOrEqual(width);
    return {};
  }, { onRechargeCredits: recharge });
  expect(result.dom).toBe(result.computed);
});

it('offers Top up only on the gateway’s own refusal, not on the balance or another provider’s quota failure', () => {
  expect(isCreditExhaustion(item.outcome)).toBe(true);
  expect(isCreditExhaustion({ kind: 'done' })).toBe(false);
  // A refusal that names its own reason is about an allowance: topping up one's own credits would not lift it.
  expect(isCreditExhaustion({ kind: 'error', detail: '{"error":{"code":"credits_exhausted","reason_code":"allowance","message":"咕咕积分用完了"}}' })).toBe(false);
  // The same refusal as Pi records it on a phone: the gateway's words with its code, nothing rewritten.
  expect(isCreditExhaustion({ kind: 'error', reason: 'prompt_failed', detail: '400: {"message":"咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。","code":"credits_exhausted"}' })).toBe(true);
  expect(isCreditExhaustion({ kind: 'error', reason: 'prompt_failed', said: 'Weekly usage limit reached' })).toBe(false);
  expect(isCreditExhaustion({ kind: 'error', detail: '{"error":{"code":"credits_exhausted","message":"Provider credits exhausted"}}' })).toBe(false);
  expect(isCreditExhaustion({ kind: 'error', said: '这个账号还没有咕咕积分。充值或开通会员后再发一次。', detail: '{"error":{"code":"no_credits","message":"这个账号还没有咕咕积分。"}}' })).toBe(false);
});

it('does not invent a Top up button when the host did not connect that action', async () => {
  await renderAndMeasureUnit(turnOutcomeUnitDef, item, makeContractCtx({ width: 360 }), host => {
    expect(host.querySelector('[data-slot="credit-recharge"]')).toBeNull();
    expect(host.querySelector('[data-slot="turn-outcome-reason"]')?.textContent).toBe(said);
    return {};
  });
});
