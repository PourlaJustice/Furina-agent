import fs from 'node:fs';
import path from 'node:path';
import { readJSON, writeJSON } from './storage';
import { memoryCommand } from './member-memory';
import { normalizeEvent, type ContextMessage, type GroupEvent } from './group-context';
export type HistoryCoverage = { count: number; boundaryReached: boolean; interrupted: boolean };
// Archives are scoped to allowed groups. Never fetch quoted/forwarded chains, media URLs or private messages.
export class QQMemberHistory {
  private available = true;
  private rows = new Map<string, Map<string, ContextMessage>>();
  private state: { groups: Record<string, { cursor?: string; boundaryReached: boolean }>; blocked: Record<string, number>; deleted: Record<string, true> };
  constructor(private directory: string, private allowed: string[], private active: (group: string, user: string) => boolean = () => true) {
    this.state = { groups: {}, blocked: {}, deleted: {} };
    try { const value=readJSON(path.join(directory,'state.json'),this.state); if(!value.groups||!value.blocked||!value.deleted)throw Error('INVALID_HISTORY_STATE'); this.state=value; } catch { this.available=false; console.warn('[QQ] history status=unavailable'); }
  }
  private file(group: string): string { if (!this.available)throw Error('HISTORY_STORAGE_UNAVAILABLE'); if (!this.allowed.includes(group)) throw Error('HISTORY_SCOPE'); return path.join(this.directory, group + '.jsonl'); }
  private get(group: string): Map<string, ContextMessage> {
    if (!this.rows.has(group)) {
      const rows = new Map<string, ContextMessage>(), file = this.file(group);
      if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue; const m = JSON.parse(line) as ContextMessage;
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
    if (/https?:|api[ _-]?key|access[ _-]?token|bearer|cookie|密码|密钥|密鑰|口令|身份证|身份證|银行卡|銀行卡|住址|家庭地址|经纬|經緯|坐标|座標|\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b/i.test(message.text)) return;
    const rows = this.get(message.groupId); if (rows.has(message.messageId)) return;
    const clean: ContextMessage = { ...message, text: message.text.slice(0, 3000), media: [], atQQs: [], textWithMentions: undefined, location: undefined };
    fs.mkdirSync(this.directory, { recursive: true }); fs.appendFileSync(this.file(message.groupId), JSON.stringify(clean) + '\n'); rows.set(clean.messageId, clean);
  }
  forget(group: string, user: string): void {
    this.state.blocked[group + ':' + user] = Number.MAX_SAFE_INTEGER;
    const rows = this.get(group); for (const [id, m] of rows) if (m.userId === user) rows.delete(id);
    this.rewrite(group); this.saveState();
  }
  resume(group: string,user: string): void { this.state.blocked[group+':'+user]=Date.now(); this.saveState(); }
  removeMany(group: string, ids: string[]): void { for(const id of ids){this.state.deleted[group+':'+id]=true;this.get(group).delete(id);} this.rewrite(group);this.saveState(); }
  recalled(group: string, id: string): void { if (!this.allowed.includes(group)) return; this.state.deleted[group + ':' + id] = true; this.get(group).delete(id); this.rewrite(group); this.saveState(); }
  private rewrite(group: string): void { fs.mkdirSync(this.directory, { recursive: true }); const f = this.file(group); fs.writeFileSync(f + '.tmp', [...this.get(group).values()].map(m => JSON.stringify(m)).join('\n') + '\n'); fs.renameSync(f + '.tmp', f); }
  async sync(group: string, call: (params: Record<string, unknown>) => Promise<unknown>, signal: AbortSignal): Promise<HistoryCoverage> {
    const rows = this.get(group), state = this.state.groups[group] ??= { boundaryReached: false };
    const deadline = Date.now() + 40000; let interrupted = false;
    const page = async (cursor?: string) => {
      signal.throwIfAborted(); const data = await call({ group_id: group, count: 100, ...(cursor ? { message_seq: cursor } : {}), reverse_order: true, disable_get_url: true, parse_mult_msg: false }) as { messages?: unknown[] };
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
      if (!recent.length && !rows.size) state.boundaryReached = true;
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
}
