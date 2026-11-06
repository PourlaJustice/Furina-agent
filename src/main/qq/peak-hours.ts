import type { V2Config } from './config';
import type { ContextMessage } from './group-context';

const beijing = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function peakHoursState(config: V2Config, now = Date.now()): { peak: boolean; date: string; time: string; reason: string } {
  const parts = Object.fromEntries(beijing.formatToParts(now).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`, time = `${parts.hour}:${parts.minute}`;
  const settings = config.conversation.peakHoursMentionOnly;
  if (!settings.enabled) return { peak: false, date, time, reason: 'disabled' };
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  if (!settings.weekdays.includes(weekday)) return { peak: false, date, time, reason: 'weekend' };
  if (settings.holidayDates.includes(date)) return { peak: false, date, time, reason: 'holiday' };
  const peak = settings.windows.some(w => time >= w.start && time < w.end);
  return { peak, date, time, reason: peak ? 'peak_window' : 'offpeak_window' };
}
export function allowedByPeakHours(config: V2Config, message: ContextMessage, selfQQ: string, now = Date.now()): boolean {
  return !peakHoursState(config, now).peak || message.atQQs.includes(selfQQ);
}
