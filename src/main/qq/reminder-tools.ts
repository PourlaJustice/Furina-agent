import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { formatReminderTime, parseDueTime } from '../reminder-time';
import { readJSON, writeJSON } from './storage';

const reminderSchema = z.object({
  id: z.string(), groupId: z.string().regex(/^\d+$/), creatorQQ: z.string().regex(/^\d+$/),
  text: z.string().max(500), dueAt: z.number().finite(), createdAt: z.number().finite(),
  delivery: z.enum(['scheduled', 'sending', 'sent', 'expired', 'unknown']),
});
const todoSchema = z.object({ id: z.string(), groupId: z.string(), creatorQQ: z.string(), text: z.string().max(500), done: z.boolean(), createdAt: z.number() });
const storeSchema = z.object({ version: z.literal(1), reminders: z.array(reminderSchema), todos: z.array(todoSchema) });
export type QQReminder = z.infer<typeof reminderSchema>;
export class QQTasks {
  private file: string;
  private store: z.infer<typeof storeSchema>;
  private timer: ReturnType<typeof setInterval>;
  private busy = false;
  private stopped = false;
  constructor(directory: string, private allowed: Set<string>, private online: () => boolean,
    private send: (reminder: QQReminder) => Promise<void>, private graceSeconds = 600, private maxPerUser = 10) {
    this.file = path.join(directory, 'reminders-v2.json');
    this.store = storeSchema.parse(readJSON(this.file, { version: 1, reminders: [], todos: [] }));
    for (const rem of this.store.reminders) if (rem.delivery === 'sending') rem.delivery = 'unknown';
    this.save();
    this.timer = setInterval(() => { void this.drain().catch(() => console.warn('[QQ] reminder status=storage_error')); }, 1000);
    this.timer.unref();
  }
  private save(): void {
    this.store.reminders = this.store.reminders.filter(r => r.delivery === 'scheduled' || r.delivery === 'sending' || Date.now() - r.dueAt < 7 * 86400000);
    writeJSON(this.file, this.store);
  }
  stop(): void { this.stopped = true; clearInterval(this.timer); }
  create(groupId: string, creatorQQ: string, text: string, time: string): string {
    if (!this.allowed.has(groupId)) throw new Error('GROUP_NOT_ALLOWED');
    const dueAt = parseDueTime(time);
    if (dueAt === null || dueAt <= Date.now() || dueAt - Date.now() > 366 * 86400000) return '时间无效。请使用“10分钟后”“明天09:00”或北京时间完整日期，时间须在未来一年内。';
    if (!text.trim() || text.length > 500) return '提醒内容不能为空且最多500字。';
    if (this.store.reminders.filter(r => r.groupId === groupId && r.creatorQQ === creatorQQ && r.delivery === 'scheduled').length >= this.maxPerUser) return '你在本群的待提醒数量已达上限，请先取消旧提醒。';
    const rem: QQReminder = { id: randomUUID(), groupId, creatorQQ, text: text.trim(), dueAt, createdAt: Date.now(), delivery: 'scheduled' };
    this.store.reminders.push(rem);
    try { this.save(); } catch (error) { this.store.reminders = this.store.reminders.filter(r => r.id !== rem.id); throw error; }
    return `已设置群提醒：${rem.text}\n时间：${formatReminderTime(dueAt)}\nID：${rem.id}\n到点在当前群@你；电脑和机器人需要保持运行。`;
  }
  list(groupId: string, userId: string, owner = false): string {
    const rows = this.store.reminders.filter(r => r.groupId === groupId && (owner || r.creatorQQ === userId));
    return rows.length ? rows.map(r => `${r.id} | ${formatReminderTime(r.dueAt)} | ${r.text} | ${r.delivery}`).join('\n') : '你在当前群没有提醒记录。';
  }
  cancel(groupId: string, userId: string, id: string, owner = false): string {
    const index = this.store.reminders.findIndex(r => r.id === id && r.groupId === groupId && (owner || r.creatorQQ === userId));
    if (index < 0) return '未找到你在当前群可取消的提醒。';
    if (this.store.reminders[index].delivery !== 'scheduled') return '该提醒已发送、过期或发送结果未知，不能当作待发提醒取消。';
    const [rem] = this.store.reminders.splice(index, 1);
    try { this.save(); } catch (error) { this.store.reminders.splice(index, 0, rem); throw error; }
    return '已取消这条群提醒。';
  }
  todo(groupId: string, userId: string, action: 'add' | 'list' | 'complete' | 'delete', text = '', id = ''): string {
    const mine = () => this.store.todos.filter(t => t.groupId === groupId && t.creatorQQ === userId);
    if (action === 'list') return mine().map(t => `${t.id} | ${t.done ? '已完成' : '未完成'} | ${t.text}`).join('\n') || '你在当前群没有待办。';
    const previous = JSON.parse(JSON.stringify(this.store.todos)) as typeof this.store.todos;
    let result: string;
    if (action === 'add') {
      if (!text.trim() || text.length > 500 || mine().length >= 50) return '内容不能为空且最多500字，每人在本群最多50条待办。';
      const todo = { id: randomUUID(), groupId, creatorQQ: userId, text: text.trim(), done: false, createdAt: Date.now() };
      this.store.todos.push(todo); result = `已添加群待办：${todo.text}，ID：${todo.id}`;
    } else {
      const item = mine().find(t => t.id === id);
      if (!item) return '未找到你在当前群的这条待办。';
      if (action === 'complete') item.done = true;
      else this.store.todos = this.store.todos.filter(t => t.id !== id);
      result = action === 'complete' ? '已完成这条群待办。' : '已删除这条群待办。';
    }
    try { this.save(); } catch (error) { this.store.todos = previous; throw error; }
    return result;
  }
  async drain(now = Date.now()): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      for (const rem of this.store.reminders) {
        if (rem.delivery !== 'scheduled' || rem.dueAt > now) continue;
        if (!this.allowed.has(rem.groupId) || now - rem.dueAt > this.graceSeconds * 1000) { rem.delivery = 'expired'; this.save(); continue; }
        if (!this.online() || this.stopped) continue;
        rem.delivery = 'sending';
        try { this.save(); } catch (error) { rem.delivery = 'scheduled'; throw error; }
        try { await this.send(rem); rem.delivery = 'sent'; }
        catch { rem.delivery = 'unknown'; }
        this.save();
        console.log(`[QQ] reminder status=${rem.delivery} group=${rem.groupId}`);
      }
    } finally { this.busy = false; }
  }
}
