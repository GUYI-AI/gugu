import { afterAll, describe, expect, it } from 'vitest';
import { i18n } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import type { SessionMessageValues } from '@renderer/localization/locale-store';
import { scheduleRuleText } from './session-schedule-format';

const start = i18n.language;
afterAll(() => i18n.changeLanguage(start));
async function say(expr: string, locale: 'zh-CN' | 'en-US') {
  await i18n.changeLanguage(locale);
  return scheduleRuleText({ expr } as never, locale, (key: SessionMessageLookupKey, values?: SessionMessageValues) => translateSessionMessage(key, values));
}

describe('scheduleRuleText — a rule in the words a person would use', () => {
  it.each([
    ['0 9 * * *', '每天 09:00', 'Every day at 09:00'],
    ['30 17 * * 5', '每周五 17:30', 'Every Fri at 17:30'],
    ['0 9 * * 1-5', '工作日 09:00', 'Weekdays at 09:00'],
    ['0 9,18 * * *', '每天 09:00、18:00', 'Every day at 09:00 and 18:00'],
    ['0 9 * * 1,3', '每周一、周三 09:00', 'Every Mon and Wed at 09:00'],
    ['0 10 1 * *', '每月 1 日 10:00', 'Monthly on day 1 at 10:00'],
    ['0 * * * *', '每小时', 'Every hour'],
    ['*/30 * * * *', '每 30 分钟', 'Every 30 minutes'],
    ['*/30 9-21 * * *', '每天 09:00 到 21:30，每 30 分钟', 'Every day 09:00–21:30, every 30 minutes'],
    ['0 9-18 * * 1-5', '工作日 09:00 到 18:00，每小时', 'Weekdays 09:00–18:00, every hour'],
    ['0 9 * * 7', '每周日 09:00', 'Every Sun at 09:00'],
  ])('%s', async (expr, zh, en) => {
    expect(await say(expr, 'zh-CN')).toBe(zh);
    expect(await say(expr, 'en-US')).toBe(en);
  });

  it('leaves a rule it has no sentence for to cronstrue, ❌ half a sentence', async () => {
    // Every 45 minutes is not an even gap; a month or a mixed day rule names more than a day.
    for (const expr of ['*/45 * * * *', '0 9 1 6 *', '0 9 1 * 1', '15 * * * *', '0 9 * * 1#2']) {
      expect(await say(expr, 'zh-CN')).not.toBeNull();
      expect(await say(expr, 'zh-CN')).not.toMatch(/^(每天|工作日|每 \d+ 分钟|每小时$)/);
    }
  });

  it('shows a rule that is not valid as it is written', async () => {
    expect(await say('99 9 * * *', 'zh-CN')).toBe('99 9 * * *');
    expect(await say('hello', 'zh-CN')).toBe('hello');
  });
});
