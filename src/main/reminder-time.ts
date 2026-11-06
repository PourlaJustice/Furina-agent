// Shared desktop/QQ time parser. All calendar expressions use Beijing time, independent of host timezone.
export function formatReminderTime(ts: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' }).format(ts) + ' 北京时间';
}
export function parseDueTime(input: string, now = Date.now()): number | null {
  const s = String(input ?? '').trim();
  const relative = s.match(/^(\d+)\s*(秒|分钟|小时|天)后$/);
  if (relative) {
    const due = now + Number(relative[1]) * ({ 秒: 1000, 分钟: 60000, 小时: 3600000, 天: 86400000 }[relative[2]] ?? 0);
    return Number.isFinite(due) && due > now && due - now <= 366 * 86400000 ? due : null;
  }
  const offset = 8 * 3600000;
  const bj = new Date(now + offset);
  function calendar(y: number, month: number, day: number, h: number, m: number, sec = 0): number | null {
    if (h < 0 || h > 23 || m < 0 || m > 59 || sec < 0 || sec > 59) return null;
    const d = new Date(Date.UTC(y, month - 1, day, h, m, sec));
    return d.getUTCFullYear() === y && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.getTime() - offset : null;
  }
  const full = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (full) return calendar(+full[1], +full[2], +full[3], +full[4], +full[5], +(full[6] ?? 0));
  const clock = s.match(/^(今天|明天|后天|今晚)?\s*(\d{1,2}):(\d{1,2})$/);
  const cn = s.match(/^(今天|明天|后天|今晚)?\s*(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})点(?:(\d{1,2})分?|半)?$/);
  if (!clock && !cn) return null;
  const day = clock?.[1] ?? cn?.[1];
  let h = +(clock?.[2] ?? cn![3]);
  const minute = +(clock?.[3] ?? cn?.[4] ?? (s.includes('半') ? 30 : 0));
  const period = cn?.[2];
  if (period && h > 12) return null;
  if (period === '凌晨' && h === 12) h = 0;
  if (['下午', '晚上', '中午'].includes(period ?? '') && h < 12) h += 12;
  const date = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + (day === '明天' ? 1 : day === '后天' ? 2 : 0)));
  let due = calendar(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), h, minute);
  if (due !== null && due <= now && !day) due += 86400000;
  return due;
}
