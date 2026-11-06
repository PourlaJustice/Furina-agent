import type { Segment } from './group-context';

// Only real OneBot @ segments can select a target. Nicknames and typed @ text never do.
export function chatInviteTarget(parts: Segment[], selfQQ: string): string | undefined {
  const ats = parts.filter(p => p.type === 'at').map(p => String(p.data.qq ?? ''));
  if (!ats.includes(selfQQ) || ats.includes('all')) return;
  const targets = [...new Set(ats.filter(qq => qq !== selfQQ && /^\d{5,15}$/.test(qq)))];
  if (targets.length !== 1) return;
  const target = targets[0];
  const command = parts.map(p => p.type === 'text' ? String(p.data.text ?? '')
    : p.type === 'at' ? (String(p.data.qq) === selfQQ ? ' ' : '<#' + String(p.data.qq) + '>') : ' ').join('').slice(0, 4000);
  const pattern = /^(?:(?:请|請|麻烦|麻煩|帮我|幫我|可以|能不能|能否|能|你|去|主动|主動|先|试着|試著|试试|試試|和|跟|与|與|找一下|找|向|来|來)\s*)*<#(\d{5,15})>\s*(?:(?:和|跟|与|與)\s*)?(?:一起\s*)?(?:聊天|聊聊|聊一聊|聊两句|聊兩句|聊几句|聊幾句|聊一下|聊|打个招呼|打個招呼|打招呼|说说话|說說話|说句话|說句話)(?:吧|呀|呗|唄|呢|嘛|啊)?(?:[\s，,：:。！!？?]|$)/u;
  // A negated or quoted instruction is not an invitation. Support either @ order and repeated lines.
  const lines = command.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.some(line => /不要|别|別|不用|不许|不許|禁止|停止|取消|不想|不愿|不願|拒绝|拒絕|不准/.test(line))) return;
  return lines.some(line => pattern.exec(line)?.[1] === target) ? target : undefined;
}
