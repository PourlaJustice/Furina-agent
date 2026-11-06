import type { ContextMessage } from './group-context';
import type { V2Config } from './config';
export type Trigger = 'mention' | 'name' | 'reply' | 'followup' | 'proactive';
export type GroupActivity = { lastReplyAt: number; lastRequester: string; lastEvaluationAt: number; proactiveAt: number[]; sentAt: number[]; userAt: Map<string, number[]> };
export const newActivity = (): GroupActivity => ({ lastReplyAt: 0, lastRequester: '', lastEvaluationAt: 0, proactiveAt: [], sentAt: [], userAt: new Map() });
export function triggerFor(message: ContextMessage, selfId: string, window: ContextMessage[], activity: GroupActivity, config: V2Config): Trigger {
  if (message.atQQs.includes(selfId)) return 'mention';
  if (message.replyToMessageId && window.some(m => m.isSelf && m.messageId === message.replyToMessageId)) return 'reply';
  if (config.conversation.aliases.some(alias => message.text.includes(alias))) return 'name';
  if (!message.atQQs.length && Date.now() - activity.lastReplyAt < config.conversation.followupSeconds * 1000
    && ((activity.lastRequester === message.userId && message.text.length >= 2 && message.text.length <= 500)
      || (message.text.length <= 120 && /[?？]|^(那|为啥|为什么|怎么|还有|继续|好的|嗯|对|不是|再|帮我|请|你倒是|唱|来一段|來一段|来一首|來一首)/.test(message.text)))) return 'followup';
  return 'proactive';
}
export function canEvaluate(message: ContextMessage, activity: GroupActivity, config: V2Config, allow: boolean, now = Date.now()): boolean {
  activity.proactiveAt = activity.proactiveAt.filter(t => now - t < 300000);
  const sticker = message.media.some(a => a.kind === 'image' && a.isSticker);
  if (!allow || message.atQQs.length || (!sticker && (!message.text || message.text.length < 2 || /^[\s\d\p{P}\p{S}]+$/u.test(message.text)))) return false;
  if (now - activity.lastEvaluationAt < config.conversation.evaluationIntervalSeconds * 1000) return false;
  if (activity.proactiveAt.length >= config.conversation.proactiveMaxPerFiveMinutes) return false;
  if (now - (activity.proactiveAt.at(-1) ?? 0) < config.conversation.proactiveCooldownSeconds * 1000) return false;
  return true;
}
export function reserveReply(activity: GroupActivity, user: string, now = Date.now()): boolean {
  activity.sentAt = activity.sentAt.filter(t => now - t < 60000);
  const recent = (activity.userAt.get(user) ?? []).filter(t => now - t < 60000);
  if (activity.sentAt.length >= 20 || recent.length >= 6) return false;
  recent.push(now); activity.userAt.set(user, recent); activity.sentAt.push(now); return true;
}
