import cronstrue from 'cronstrue';
import 'cronstrue/locales/zh_CN';
import { differenceInCalendarDays, formatClock, formatDate } from '@/i18n/format';
import { formatAbsoluteTime } from '@renderer/lib/ui/absolute-time-format';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';
import type { SessionMessageValues } from '@renderer/localization/locale-store';
import type { TriggerConfig } from '@shared/core/automations/config';

type Translate = (key: SessionMessageLookupKey, values?: SessionMessageValues) => string;

/** 不到一小时就说还有几分钟:人扫一眼要知道的是「快了没有」。 */
const SOON_MS = 60 * 60 * 1000;

/** 定时那一刻怎么说:「今天 10:30」「明天 09:30」,再远就是「10月21日 09:00」;一小时内的带上还有几分钟。 */
export function formatScheduleWhen(at: number, locale: string, translate: Translate, now = Date.now()): string {
  const date = new Date(at);
  const days = differenceInCalendarDays(date, now);
  const time = formatClock(date, locale);
  const when =
    days === 0
      ? translate('sessionSchedule.today', { time })
      : days === 1
        ? translate('sessionSchedule.tomorrow', { time })
        : formatAbsoluteTime(date, locale, { now: new Date(now) });
  const ahead = at - now;
  if (ahead > 0 && ahead < SOON_MS) {
    return translate('sessionSchedule.inMinutes', { when, minutes: Math.max(1, Math.round(ahead / 60_000)) });
  }
  return when;
}

const NUMBERS = /^\d+(,\d+)*$/;
const clock = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
const listed = (parts: string[], locale: string) => locale.startsWith('zh') ? parts.join('、') : new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts);

/** Which days a rule names, as words; null = not one of the ones said here. */
function ruleDays(dayOfMonth: string, dayOfWeek: string, locale: string, translate: Translate): string | null {
  if (dayOfMonth !== '*') {
    return dayOfWeek === '*' && NUMBERS.test(dayOfMonth) ? translate('scheduleRule.monthDays', { days: listed(dayOfMonth.split(','), locale) }) : null;
  }
  if (dayOfWeek === '*') return translate('scheduleRule.everyDay');
  if (dayOfWeek === '1-5') return translate('scheduleRule.weekdays');
  if (!NUMBERS.test(dayOfWeek)) return null;
  // 2024-01-07 is a Sunday: cron's 0 (and 7).
  const names = dayOfWeek.split(',').map((day) => formatDate(Date.UTC(2024, 0, 7 + (Number(day) % 7)), { weekday: 'short', timeZone: 'UTC' }, locale));
  return translate('scheduleRule.weekDays', { days: listed(names, locale) });
}

/** Minutes between runs when the gap is even: every n minutes with n dividing the hour, or once on the hour; null = neither. */
function evenGap(minute: string): number | null {
  if (/^\d+$/.test(minute)) return Number(minute) === 0 ? 60 : null;
  const step = minute === '*' ? 1 : Number(/^\*\/(\d+)$/.exec(minute)?.[1] ?? 0);
  return step > 0 && 60 % step === 0 ? step : null;
}

/** A rule that repeats within a day: how often, on which days, over which hours. */
function repeatText(minute: string, hour: string, days: string, everyDay: boolean, locale: string, translate: Translate): string | null {
  const gap = evenGap(minute);
  if (gap === null) return null;
  const every = gap === 60 ? translate('scheduleRule.everyHour') : gap === 1 ? translate('scheduleRule.everyMinute') : translate('scheduleRule.everyMinutes', { count: gap });
  if (hour === '*' && everyDay) return every;
  // Said after the days: no capital in the middle of an English sentence.
  const often = every.charAt(0).toLocaleLowerCase(locale) + every.slice(1);
  if (hour === '*') return translate('scheduleRule.often', { days, often });
  const hours = /^(\d+)-(\d+)$/.exec(hour);
  if (!hours || Number(hours[1]) >= Number(hours[2])) return null;
  // `*/30 9-21` last runs at 21:30, not at 21:59.
  return translate('scheduleRule.between', { days, often, from: clock(Number(hours[1]), 0), to: clock(Number(hours[2]), 60 - gap) });
}

/** The rules people and agents actually set, in a sentence that names the days; null = left to cronstrue. */
function plainRuleText(expr: string, locale: string, translate: Translate): string | null {
  const [minute, hour, dayOfMonth, month, dayOfWeek, ...rest] = expr.split(/\s+/);
  if (dayOfWeek === undefined || month !== '*' || rest.length > 0) return null;
  const days = ruleDays(dayOfMonth, dayOfWeek, locale, translate);
  if (!days) return null;
  if (/^\d+$/.test(minute) && NUMBERS.test(hour)) {
    return translate('scheduleRule.at', { days, time: listed(hour.split(',').map((h) => clock(Number(h), Number(minute))), locale) });
  }
  return repeatText(minute, hour, days, dayOfMonth === '*' && dayOfWeek === '*', locale, translate);
}

/** 重复的那种怎么说(「每天 09:00」「工作日 09:00」),说不了的交给 cronstrue;一次性的 = null。读不懂的规则原样给出。 */
export function scheduleRuleText(trigger: TriggerConfig, locale: string, translate: Translate): string | null {
  if (trigger.at != null) return null;
  const expr = trigger.expr.trim();
  if (!expr) return null;
  try {
    // Asked first: it also refuses a rule that is not valid.
    const said = cronstrue.toString(expr, { locale: locale.startsWith('zh') ? 'zh_CN' : 'en', use24HourTimeFormat: true });
    return plainRuleText(expr, locale, translate) ?? said;
  } catch {
    return expr;
  }
}

/**
 * 最近一次没送到 / 错过,连同原因说成一句给人听的话。认得的原因码各有一句,认不出的只说没送到 —— 原文在「已安排」的运行记录里。
 * ❌ 把原因码或异常原文拼进文案。
 */
export function scheduleMissText(
  attention: 'failed' | 'missed',
  code: string | undefined,
  when: string,
  translate: Translate
): string {
  if (attention === 'missed') {
    return code === 'previous_running'
      ? translate('sessionSchedule.missed.previous_running', { when })
      : code === 'deadline_exceeded'
        ? translate('sessionSchedule.missed.deadline_exceeded', { when })
        : translate('sessionSchedule.missed.other', { when });
  }
  return code === 'interrupted_by_restart'
    ? translate('sessionSchedule.failed.interrupted_by_restart', { when })
    : code === 'no_prompt'
      ? translate('sessionSchedule.failed.no_prompt', { when })
      : translate('sessionSchedule.failed.other', { when });
}
