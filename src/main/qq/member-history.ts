import fs from 'node:fs';
import path from 'node:path';
import { readJSON, writeJSON } from './storage';
import { memoryCommand } from './member-memory';
import { normalizeEvent, type ContextMessage, type GroupEvent } from './group-context';
import { recallDialogue } from './memory-recall';
export type HistoryCoverage = { count: number; boundaryReached: boolean; interrupted: boolean };
export type ArchivedMessage = ContextMessage & { memoryForQQ?: string };
const privateText = /https?:|api[ _-]?key|access[ _-]?token|bearer|cookie|密码|密钥|密鑰|口令|身份证|身份證|银行卡|銀行卡|住址|家庭地址|经纬|經緯|坐标|座標|\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b/i;
// Archives are scoped to allowed groups. Never fetch quoted/forwarded chains, media URLs or private messages.
export class QQMemberHistory {
  private available = true;
  private rows = new Map<string, Map<string, ArchivedMessage>>();
  private state: { groups: Record<string, { gateway?: 'snowluma'; cursor?: string; boundaryReached: boolean }>; blocked: Record<string, number>; deleted: Record<string, true> };
  constructor(private directory: string, private allowed: string[], private active: (group: string, user: string) => boolean = () => true) {
    this.state = { groups: {}, blocked: {}, deleted: {} };
    try { const value=readJSON(path.join(directory,'state.json'),this.state); if(!value.groups||!value.blocked||!value.deleted)throw Error('INVALID_HISTORY_STATE'); this.state=value; } catch { this.available=false; console.warn('[QQ] history status=unavailable'); }
  }
  private file(group: string): string { if (!this.available)throw Error('HISTORY_STORAGE_UNAVAILABLE'); if (!this.allowed.includes(group)) throw Error('HISTORY_SCOPE'); return path.join(this.directory, group + '.jsonl'); }
  private get(group: string): Map<string, ArchivedMessage> {
    if (!this.rows.has(group)) {
      const rows = new Map<string, ArchivedMessage>(), file = this.file(group);
      if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue; const m = JSON.parse(line) as ArchivedMessage;
        if (m.groupId === group && /^\d{5,15}$/.test(m.userId) && /^-?\d+$/.test(m.messageId) && typeof m.text === 'string' && Number.isFinite(m.timestamp)) rows.set(m.messageId, m);
      }
      this.rows.set(group, rows);
    }
    return this.rows.get(group)!;
  }
  private saveState(): void { writeJSON(path.join(this.directory, 'state.json'), this.state); }
  add(message: ContextMessage): void {
    if (!this.allowed.includes(message.groupId) || message.isSelf || !message.text || message.location || message.text.startsWith('/') || memoryCommand(message.text) || !this.active(message.groupId,message.userId)) return;
    if (this.state.deleted[message.groupId + ':' + message.messageId] || message.timestamp <= (this.state.blocked[message.groupId + ':' + message.userId] ?? 0)) return;
    if (privateText.test(message.text)) return;
    this.append(message);
  }
  addReply(message: ContextMessage, source: ContextMessage): void {
    if (!message.isSelf || message.groupId !== source.groupId || !message.text || privateText.test(message.text)
      || this.state.deleted[message.groupId + ':' + message.messageId] || !this.active(message.groupId, source.userId)) return;
    const original = this.get(message.groupId).get(source.messageId);
    if (!original || original.isSelf || original.userId !== source.userId || original.timestamp <= (this.state.blocked[message.groupId + ':' + source.userId] ?? 0)
      || this.state.deleted[message.groupId + ':' + source.messageId]) return;
    this.append({ ...message, memoryForQQ: source.userId, replyToMessageId: source.messageId });
  }
  private append(message: ArchivedMessage): void {
    const rows = this.get(message.groupId); if (rows.has(message.messageId)) return;
    const clean: ArchivedMessage = { ...message, text: message.text.slice(0, 3000), media: [], atQQs: [], textWithMentions: undefined, location: undefined };
    fs.mkdirSync(this.directory, { recursive: true }); fs.appendFileSync(this.file(message.groupId), JSON.stringify(clean) + '\n'); rows.set(clean.messageId, clean);
  }
  forget(group: string, user: string): void {
    this.state.blocked[group + ':' + user] = Number.MAX_SAFE_INTEGER;
    const rows = this.get(group); for (const [id, m] of rows) if ((m.memoryForQQ ?? m.userId) === user) rows.delete(id);
    this.rewrite(group); this.saveState();
  }
  resume(group: string,user: string): void { this.state.blocked[group+':'+user]=Date.now(); this.saveState(); }
  removeMany(group: string, ids: string[]): void {
    if (!ids.length) return;
    const removed = new Set(ids);
    const rows = this.get(group);
    for (const [id, message] of rows) {
      if (message.isSelf && message.replyToMessageId && removed.has(message.replyToMessageId)) removed.add(id);
    }
    for (const id of removed) {
      this.state.deleted[group + ':' + id] = true;
      rows.delete(id);
    }
    this.rewrite(group);
    this.saveState();
  }
  recalled(group: string, id: string): void { if (this.allowed.includes(group)) this.removeMany(group, [id]); }
  private rewrite(group: string): void { fs.mkdirSync(this.directory, { recursive: true }); const f = this.file(group); fs.writeFileSync(f + '.tmp', [...this.get(group).values()].map(m => JSON.stringify(m)).join('\n') + '\n'); fs.renameSync(f + '.tmp', f); }
  async sync(group: string, call: (params: Record<string, unknown>) => Promise<unknown>, signal: AbortSignal, gateway?: 'snowluma'): Promise<HistoryCoverage> {
    const rows = this.get(group);
    // Message IDs and pagination cursors belong to the gateway that returned them.
    if (this.state.groups[group]?.gateway !== gateway) this.state.groups[group] = { gateway, boundaryReached: false };
    const state = this.state.groups[group] ??= { boundaryReached: false };
    const deadline = Date.now() + 40000; let interrupted = false;
    const page = async (cursor?: string) => {
      signal.throwIfAborted();
      const params = gateway === 'snowluma'
        ? { group_id: Number(group), count: 100, ...(cursor ? { message_id: Number(cursor) } : {}), reverse_order: true }
        : { group_id: group, count: 100, ...(cursor ? { message_seq: cursor } : {}), reverse_order: true, disable_get_url: true, parse_mult_msg: false };
      const data = await call(params) as { messages?: unknown[] };
      signal.throwIfAborted(); if (!Array.isArray(data?.messages)) throw Error('HISTORY_RESPONSE_INVALID');
      const valid = data.messages.flatMap((raw: any) => {
        if ((raw.group_id !== undefined && String(raw.group_id) !== group) || !Array.isArray(raw.message) || !/^\d{5,15}$/.test(String(raw.user_id ?? raw.sender?.user_id)) || !/^-?\d+$/.test(String(raw.message_id)) || !Number.isFinite(Number(raw.time)) || Number(raw.time) <= 0) return [];
        const m = normalizeEvent({ ...raw, group_id: group, user_id: raw.user_id ?? raw.sender.user_id, self_id: raw.self_id ?? '0' } as GroupEvent); return [m];
      });
      for (const m of valid) this.add(m);
      return valid.sort((a,b) => a.timestamp - b.timestamp || a.messageId.localeCompare(b.messageId, undefined, { numeric: true }));
    };
    try {
      // Refresh recent messages on every request, then resume the durable older-history cursor.
      const recent = await page();
      if (!state.cursor && recent.length) state.cursor = recent[0].messageId;
      if (!recent.length && !state.cursor) return { count: rows.size, boundaryReached: false, interrupted: true };
      while (!state.boundaryReached && Date.now() < deadline) {
        const old = state.cursor, batch = await page(old);
        const first = batch[0]?.messageId;
        if (!first || first === old) state.boundaryReached = true;
        else state.cursor = first;
        this.saveState();
      }
    } catch { signal.throwIfAborted(); interrupted = true; }
    this.saveState(); return { count: rows.size, boundaryReached: state.boundaryReached, interrupted };
  }
  member(group: string, user: string): ContextMessage[] { return [...this.get(group).values()].filter(m => m.userId === user && m.timestamp > (this.state.blocked[group + ':' + user] ?? 0) && !this.state.deleted[group + ':' + m.messageId]).sort((a,b) => a.timestamp - b.timestamp); }
  affinityRows(group: string, bot: string): ArchivedMessage[] {
    return [...this.get(group).values()].filter(message => {
      if (this.state.deleted[group + ':' + message.messageId] || message.location || privateText.test(message.text)) return false;
      const fromBot = message.userId === bot;
      if (fromBot && !message.memoryForQQ) return true;
      const ownUser = fromBot ? message.memoryForQQ : message.userId;
      return !!ownUser && Boolean(message.isSelf) === fromBot && /^\d{5,15}$/.test(ownUser) &&
        this.active(group, ownUser) && message.timestamp > (this.state.blocked[group + ':' + ownUser] ?? 0);
    });
  }
  recall(source: ContextMessage, current: readonly ContextMessage[]): string | undefined {
    const { groupId: group, userId: user } = source;
    if (!this.active(group, user)) return;
    const blocked = this.state.blocked[group + ':' + user] ?? 0;
    try {
      const rows = this.get(group);
      const own = [...rows.values()].filter(message => {
        const original = message.isSelf && message.replyToMessageId ? rows.get(message.replyToMessageId) : message;
        return original && !original.isSelf && original.userId === user && (message.memoryForQQ ?? message.userId) === user
          && original.timestamp > blocked && !this.state.deleted[group + ':' + message.messageId]
          && !this.state.deleted[group + ':' + original.messageId];
      });
      return recallDialogue(own, current, source);
    } catch {
      return undefined;
    }
  }
}
