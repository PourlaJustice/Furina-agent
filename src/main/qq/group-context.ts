import { chatInviteTarget } from './chat-invite';
import { sharedLocation, type SharedLocation } from './dining-location';

export type Segment = { type: string; data: Record<string, unknown> };
export type GroupEvent = {
  post_type: string; message_type: string; self_id: string | number;
  group_id: string | number; user_id: string | number; message_id: string | number;
  time?: number; message: Segment[]; sender?: { card?: string; nickname?: string; role?: string };
};
export type Attachment = { id: string; kind: 'image' | 'record'; url?: string; isSticker?: boolean };
export type ContextMessage = {
  groupId: string; messageId: string; userId: string; displayName: string; timestamp: number;
  location?: SharedLocation; isSelf: boolean; text: string; textWithMentions?: string; chatTargetQQ?: string; replyToMessageId?: string; atQQs: string[]; media: Attachment[];
};
export function normalizeEvent(event: GroupEvent): ContextMessage {
  const id = String(event.message_id);
  const text = event.message.filter(p => p.type === 'text').map(p => String(p.data?.text ?? '')).join('').trim().slice(0, 3000);
  const reply = event.message.find(p => p.type === 'reply');
  return {
    groupId: String(event.group_id), messageId: id, userId: String(event.user_id), location: sharedLocation(event.message),
    displayName: String(event.sender?.card || event.sender?.nickname || event.user_id).replace(/[\r\n]/g, ' ').slice(0, 60),
    timestamp: event.time ? event.time * 1000 : Date.now(), isSelf: String(event.user_id) === String(event.self_id), text,
    textWithMentions: event.message.map(p => p.type === 'text' ? String(p.data?.text ?? '') : p.type === 'at' ? '@[QQ:' + String(p.data?.qq ?? '') + ']' : ' ').join('').trim().slice(0, 4000),
    chatTargetQQ: chatInviteTarget(event.message, String(event.self_id)),
    replyToMessageId: reply ? String(reply.data?.id ?? '') : undefined,
    atQQs: event.message.filter(p => p.type === 'at').map(p => String(p.data?.qq ?? '')),
    media: event.message.flatMap((p, i): Attachment[] => p.type === 'image' || p.type === 'record'
      ? [{ id: `${id}:${i}`, kind: p.type, ...(typeof p.data?.url === 'string' ? { url: p.data.url } : {}), ...(p.type === 'image' ? { isSticker: Number(p.data?.sub_type) === 1 } : {}) }] : []),
  };
}
export class GroupContext {
  private windows = new Map<string, ContextMessage[]>();
  private revisions = new Map<string, number>();
  private seen = new Map<string, number>();
  add(message: ContextMessage): boolean {
    const key = `${message.groupId}:${message.messageId}`;
    if (this.seen.has(key)) {
      // A self echo may arrive before the API acknowledgement. Enrich its known voice transcript without adding an eleventh message.
      const existing = this.windows.get(message.groupId)?.find(m => m.messageId === message.messageId);
      if (existing?.isSelf && message.isSelf && !existing.text && message.text) { existing.text = message.text; this.bump(message.groupId); }
      return false;
    }
    this.seen.set(key, Date.now());
    if (this.seen.size > 10000) {
      const now = Date.now();
      for (const [id, at] of this.seen) if (now - at > 6 * 3600000 || this.seen.size > 8000) this.seen.delete(id);
    }
    this.windows.set(message.groupId, [...(this.windows.get(message.groupId) ?? []), message].slice(-10));
    this.bump(message.groupId); return true;
  }
  get(group: string): ContextMessage[] { return [...(this.windows.get(group) ?? [])]; }
  revision(group: string): number { return this.revisions.get(group) ?? 0; }
  private bump(group: string): void { this.revisions.set(group, this.revision(group) + 1); }
  forget(group: string, user?: string): void {
    this.windows.set(group, user ? this.get(group).filter(m => m.userId !== user) : []); this.bump(group);
  }
  remove(group: string, id: string): void {
    this.windows.set(group, this.get(group).filter(m => m.messageId !== id)); this.bump(group);
  }
}
const beijingTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function formatContext(messages: ContextMessage[], sourceId?: string): string {
  // JSON lines keep nicknames and message bodies as quoted data, never role delimiters.
  return messages.slice(-10).map(m => {
    const limit = m.messageId === sourceId ? 3000 : 260;
    const original = m.textWithMentions && m.atQQs.length ? m.textWithMentions : m.text;
    return JSON.stringify({
      id: m.messageId, qq: m.userId, name: m.displayName, self: m.isSelf || undefined,
      time: beijingTime.format(m.timestamp),
      sharedLocation: m.location?.label,
      text: original.length > limit ? original.slice(0, limit) + '…' : original,
      at: m.atQQs.length ? m.atQQs : undefined, replyTo: m.replyToMessageId,
      media: m.media.length ? m.media.map(a => ({ id: a.id, kind: a.kind, isSticker: a.isSticker })) : undefined,
    });
  }).join('\n');
}
