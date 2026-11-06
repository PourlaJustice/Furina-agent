import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { app } from 'electron';
import { z } from 'zod';
import { mcpManager } from '../ai/mcp';
import { parseV2Config } from './config';
import { OneBotClient } from './onebot-client';
import { GroupContext, normalizeEvent, type ContextMessage, type GroupEvent, type Segment } from './group-context';
import { canEvaluate, newActivity, reserveReply, triggerFor, type GroupActivity, type Trigger } from './reply-policy';
import { QQTasks, type QQReminder } from './reminder-tools';
import { QQMedia, voiceText, type ReplyPlan } from './media';
import { answerSocial, decideParticipation, summarizeMemberMemory } from './social-agent';
import { readJSON, writeJSON } from './storage';
import { withAbort, type QQInvocation } from './tool-bridge';
import { classifyQQFailure } from './failure';
import { attachQuotedImages, nativeQQVisionEnabled } from './vision';
import { QQFavoriteStickers } from './favorite-stickers';
import { allowedByPeakHours, peakHoursState } from './peak-hours';
import { QQMemberMemory, memoryCommand } from './member-memory';
import { memberCardRequest, resolveMemberHint } from './member-card';
import { QQMemberHistory } from './member-history';
import { summarizeHistoryCard, clearHistoryCardCache, clearGroupHistoryCardCache } from './history-card-summary';

type Job = { message: ContextMessage; trigger: Trigger; at: number; snapshot?: ContextMessage[] };
type GroupWork = { activity: GroupActivity; priority: Job[]; explicit: Job[]; passive?: Job; timer?: ReturnType<typeof setTimeout>; firstAt: number; busy: boolean; activeJob?: Job; controller?: AbortController };
const overridesSchema = z.record(z.object({ allowUnmentioned: z.boolean().optional(), voiceMode: z.enum(['auto', 'requested', 'off']).optional() }));
const receiptSchema = z.object({ version: z.literal(1), entries: z.record(z.object({ at: z.number(), status: z.enum(['accepted', 'sent', 'failed_or_unknown', 'ignored']) })) });

export function startQQV2(raw: Record<string, unknown>, moduleStamp: number): () => void {
  const config = parseV2Config(raw);
  const allowed = new Set(config.allowedGroups);
  const directory = path.join(app.getPath('userData'), 'qq-bot');
  const runtimeFile = path.join(directory, 'runtime.json');
  const receiptFile = path.join(directory, 'receipts-v2.json');
  const overrideFile = path.join(directory, 'group-overrides-v2.json');
  const receipts = receiptSchema.parse(readJSON(receiptFile, { version: 1, entries: {} }));
  const overrides = overridesSchema.parse(readJSON(overrideFile, {}));
  const contexts = new GroupContext();
  const history = new QQMemberHistory(path.join(directory,'group-history'), config.allowedGroups, (g,u)=>memory.canRemember(g,u));
  const favorites = config.media.stickers.source === 'local' ? undefined : new QQFavoriteStickers(config, (action, params, timeout) => client.call(action, params, timeout), () => !peakHoursState(config).peak);
  const media = new QQMedia(config, favorites);
  const groups = new Map<string, GroupWork>();
  const ready = new Set<string>();
  const commandAt = new Map<string, number>();
  const configStamp = createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  let stopped = false, connected = false, qqOnline = false, selfQQ = '', running = 0;
  let connectionVersion = 0, checkingVersion: number | undefined, onlineCheckedAt = 0;
  let client: OneBotClient;
  let tasks: QQTasks;
  const memory = new QQMemberMemory(directory, config, () => !stopped && connected && qqOnline && config.mode !== 'echo' && !peakHoursState(config).peak, summarizeMemberMemory);
  let lastError: { at: number; code: string; httpStatus?: number; stage: string } | undefined;
  const alwaysReply = (user: string): boolean => config.conversation.alwaysReplyQQs.includes(user);
  const allowedNow = (message: ContextMessage): boolean => allowedByPeakHours(config, message, selfQQ);
  let peakTimer: ReturnType<typeof setTimeout> | undefined;
  let lastPeak: boolean | undefined;
  function enforcePeakHours(): void {
    const state = peakHoursState(config);
    if (state.peak) {
      memory.pauseSummary();
      favorites?.pauseIndexing();
      for (const g of groups.values()) {
        g.priority = g.priority.filter(j => allowedNow(j.message));
        g.explicit = g.explicit.filter(j => allowedNow(j.message));
        if (g.passive && !allowedNow(g.passive.message)) g.passive = undefined;
        if (g.activeJob && !allowedNow(g.activeJob.message)) g.controller?.abort();
      }
    }
    if (state.peak !== lastPeak) {
      lastPeak = state.peak;
      console.log(`[QQ] peak_hours mode=${state.peak ? 'mention_only' : 'normal'} time=${state.time}`);
    }
  }
  function schedulePeakCheck(): void {
    if (!config.conversation.peakHoursMentionOnly.enabled || stopped) return;
    peakTimer = setTimeout(() => { enforcePeakHours(); runtime(); schedulePeakCheck(); }, 60000 - Date.now() % 60000);
    peakTimer.unref();
  }
  function settings(group: string) {
    return { allowUnmentioned: config.conversation.allowUnmentioned, voiceMode: config.media.voice.mode, ...config.groupOverrides[group], ...overrides[group] };
  }
  function persistReceipts(): void {
    const now = Date.now();
    receipts.entries = Object.fromEntries(Object.entries(receipts.entries).filter(([, r]) => now - r.at < 6 * 3600000).slice(-10000));
    writeJSON(receiptFile, receipts);
  }
  function runtime(): void {
    try {
      writeJSON(runtimeFile, { version: 2, conversationVersion: 2, pid: process.pid, updatedAt: Date.now(), mode: config.mode, connected: connected && qqOnline, wsConnected: connected, moduleStamp, configStamp,
        contextMessages: 10, groups: config.allowedGroups, peakHours: peakHoursState(config), lastError, capabilities: { mcp: mcpManager.status(), media: media.status(), reminders: !stopped, memory: memory.status() } });
    } catch { console.warn('[QQ] V2 runtime status=write_error'); }
  }
  async function checkOnline(): Promise<void> {
    const version = connectionVersion;
    if (!connected || stopped || checkingVersion === version) return;
    checkingVersion = version;
    try {
      const [status, info] = await Promise.all([
        client.call('get_status', {}) as Promise<{ online?: boolean }>,
        client.call('get_login_info', {}) as Promise<{ user_id?: unknown }>,
      ]);
      if (version !== connectionVersion || stopped || !connected) return;
      qqOnline = status.online === true && /^\d{5,15}$/.test(String(info.user_id));
      if (qqOnline) selfQQ = String(info.user_id);
      onlineCheckedAt = Date.now();
    } catch { if (version === connectionVersion) qqOnline = false; }
    finally { if (checkingVersion === version) checkingVersion = undefined; runtime(); }
  }
  function work(group: string): GroupWork {
    if (!groups.has(group)) groups.set(group, { activity: newActivity(), priority: [], explicit: [], firstAt: 0, busy: false });
    return groups.get(group)!;
  }
  async function sendParts(group: string, parts: Segment[], knownVoiceText?: string): Promise<string | undefined> {
    if (stopped) throw new Error('QQ_STOPPED');
    const response = await client.call('send_group_msg', { group_id: group, message: parts }, parts.some(p => p.type === 'image' || p.type === 'record') ? 60000 : 15000) as { message_id?: unknown };
    if (response?.message_id !== undefined) {
      const id = String(response.message_id);
      const ownMessage = normalizeEvent({ post_type: 'message', message_type: 'group', self_id: selfQQ || '0', user_id: selfQQ || '0', group_id: group, message_id: id, time: Math.floor(Date.now() / 1000), message: parts, sender: { nickname: '芙宁娜' } });
      if (knownVoiceText && parts.some(p => p.type === 'record')) ownMessage.text = '[自己发出的语音内容] ' + knownVoiceText;
      contexts.add(ownMessage); return id;
    }
    return undefined;
  }
  async function sendReminder(reminder: QQReminder): Promise<void> {
    const late = Date.now() - reminder.dueAt > 30000 ? '（连接恢复后补发）' : '';
    await sendParts(reminder.groupId, [ { type: 'at', data: { qq: reminder.creatorQQ } }, { type: 'text', data: { text: ` ⏰ ${reminder.text}${late}` } } ]);
  }
  function queue(group: string): void {
    const g = work(group);
    if (g.busy || stopped) return;
    if (!g.firstAt) g.firstAt = Date.now();
    if (g.timer) clearTimeout(g.timer);
    const delay = Math.max(0, Math.min(config.conversation.debounceMs, config.conversation.maxDebounceMs - (Date.now() - g.firstAt)));
    g.timer = setTimeout(() => { g.timer = undefined; g.firstAt = 0; ready.add(group); pump(); }, delay);
  }
  function pump(): void {
    if (stopped) return;
    for (const group of ready) {
      if (running >= 2) break;
      ready.delete(group);
      const g = work(group);
      if (g.busy) continue;
      const priorityJob = g.priority.shift();
      const job = priorityJob ?? g.explicit.shift() ?? g.passive;
      if (!job) continue;
      if (!priorityJob) g.passive = undefined;
      running++; g.busy = true; g.activeJob = job;
      void execute(group, job).finally(() => {
        running--; g.busy = false; g.controller = undefined; g.activeJob = undefined;
        if (g.priority.length || g.explicit.length || g.passive) queue(group);
        pump();
      });
    }
  }
  async function execute(group: string, job: Job): Promise<void> {
    const g = work(group), id = `${group}:${job.message.messageId}`;
    const forceReply = alwaysReply(job.message.userId);
    const direct = forceReply || job.trigger !== 'proactive';
    const controller = new AbortController(); g.controller = controller;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 110000);
    let sending = false;
    try {
      if (stopped || !allowedNow(job.message) || (!forceReply && Date.now() - job.at > 120000) || receipts.entries[id]) return;
      const window = forceReply ? job.snapshot ?? [job.message] : contexts.get(group);
      // A queued message outside the ten-message window must not be secretly added as an eleventh message.
      if (!window.some(m => m.messageId === job.message.messageId)) return;
      const revision = contexts.revision(group);
      const context: QQInvocation = { groupId: group, requesterQQ: job.message.userId, sourceMessageId: job.message.messageId, trigger: job.trigger, signal: controller.signal, messages: window, forceReply, memberMemory: memory.context(group, job.message.userId, window), diningPreferences: memory.preferredDining(group, job.message.userId) };
      if (!direct) {
        if (!canEvaluate(job.message, g.activity, config, settings(group).allowUnmentioned)) return;
        g.activity.lastEvaluationAt = Date.now();
        if (!await decideParticipation(context, config.conversation.participationScoreThreshold)) return;
        if (contexts.revision(group) !== revision) return;
      }
      if (!forceReply && !reserveReply(g.activity, job.message.userId)) return;
      receipts.entries[id] = { at: Date.now(), status: 'accepted' };
      try { persistReceipts(); } catch (error) { delete receipts.entries[id]; throw error; }
      let cardRequest = config.mode !== 'echo' ? memberCardRequest(job.message, selfQQ, job.trigger !== 'proactive') : undefined;
      let cardTargetName:string|undefined;
      if(cardRequest?.targetHint){
        try{const members=await withAbort(client.call('get_group_member_list',{group_id:group,no_cache:true},8000),controller.signal);if(!Array.isArray(members))throw Error('MEMBER_LIST_INVALID');const found=resolveMemberHint(cardRequest.targetHint,members);cardRequest=found.target?{target:found.target}:{error:found.error};cardTargetName=found.name;}
        catch{controller.signal.throwIfAborted();cardRequest={error:'本次未能读取群成员名单，请真正@要查看的成员后重试。'};}
      }
      let cardReply = cardRequest ? cardRequest.error || memory.card(group, cardRequest.target!) : undefined;
      if (cardRequest?.target && memory.canRemember(group,cardRequest.target)) {
        try { const coverage=await history.sync(group, params=>withAbort(client.call('get_group_msg_history',params,10000),controller.signal),controller.signal);
        const evidence=memory.historicalEvidence(group,cardRequest.target,history.member(group,cardRequest.target));
        cardReply=memory.historicalCard(group,cardRequest.target,evidence,coverage);
        if(evidence.length>=1){
          const summary=await summarizeHistoryCard(group,cardRequest.target,evidence,controller.signal);controller.signal.throwIfAborted();if(!memory.canRemember(group,cardRequest.target))return;
          if(summary.text){
            const name=cardTargetName||evidence.at(-1)?.displayName||cardRequest.target;
            const saved=memory.saveHistoricalCard(group,cardRequest.target,name,summary.text,summary.sourceMessageIds);
            if(!saved)console.warn('[QQ] history_card status=persist_failed group='+group+' member='+cardRequest.target);
            cardReply=summary.text.replace(/^【[^\n]*的群聊角色卡】/,'【'+name+'的群聊角色卡】')+memory.cardExtras(group,cardRequest.target);
          }
          else if(summary.failureMessage)cardReply=memory.hasCardData(group,cardRequest.target)?memory.card(group,cardRequest.target)+'\n\n'+summary.failureMessage:summary.failureMessage;
          else cardReply='这次还没有足够的具体发言来整理这位成员的角色卡。';
        }

 } catch { controller.signal.throwIfAborted(); cardReply=memory.card(group,cardRequest.target); }
      }
      let targetUnavailable = false;
      if (!cardRequest && job.message.chatTargetQQ && config.mode !== 'echo') {
        try {
          const info = await withAbort(client.call('get_group_member_info', { group_id: group, user_id: job.message.chatTargetQQ, no_cache: true }, 8000), controller.signal) as { user_id?: unknown; group_id?: unknown; card?: unknown; nickname?: unknown };
          if (String(info?.user_id) !== job.message.chatTargetQQ || (info.group_id !== undefined && String(info.group_id) !== group)) throw new Error('QQ_CHAT_TARGET_INVALID');
          const name = String(info.card || info.nickname || job.message.chatTargetQQ).replace(/[\r\n]/g, ' ').slice(0, 60);
          context.chatTarget = { qq: job.message.chatTargetQQ, name };
          context.memberMemory = memory.context(group, job.message.userId, window, [job.message.chatTargetQQ]);
        } catch { controller.signal.throwIfAborted(); targetUnavailable = true; }
      }
      if (!cardRequest && !targetUnavailable && direct && config.mode !== 'echo') context.messages = await attachQuotedImages(context.messages, context.sourceMessageId, group,
        messageId => client.call('get_msg', { message_id: messageId }, 10000), controller.signal);
      if (favorites) void favorites.refresh();
      controller.signal.throwIfAborted();
      const plan: ReplyPlan = config.mode === 'echo'
        ? { action: 'reply', text: '我在，V2群聊连接正常。', voice: false }
        : cardReply ? { action: 'reply', text: cardReply, voice: false }
        : targetUnavailable ? { action: 'reply', text: '暂时没能确认这位成员在本群，请重新从群成员列表选中对方再试一次。', voice: false }
        : await answerSocial(config, context, tasks, media.catalog());
      controller.signal.throwIfAborted();
      if (!allowedNow(job.message)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
      if (forceReply) { plan.action = 'reply'; if (!plan.text.trim() && !plan.stickerId && !plan.song) plan.text = '我在听，你继续说。'; }
      if (!direct && (contexts.revision(group) !== revision || !settings(group).allowUnmentioned)) {
        receipts.entries[id] = { at: Date.now(), status: 'ignored' }; persistReceipts(); return;
      }
      if (plan.action !== 'reply') { receipts.entries[id] = { at: Date.now(), status: 'ignored' }; persistReceipts(); return; }
      if (context.chatTarget) {
        plan.collectSticker = undefined;
        plan.action = 'reply'; plan.voice = false; plan.replyToMessageId = undefined;
        if (!plan.text.trim()) plan.text = '咳，来聊两句吧！你今天有什么想分享的吗？';
      }
      // The opening is text so a genuine QQ @ can accompany it reliably.
      const batches = context.chatTarget || cardReply
        ? [[{ type: 'text', data: { text: plan.text } }] as Segment[]]
        : await media.prepare(group, plan, job.message.text, settings(group).voiceMode, controller.signal);
      if (!batches.length) throw new Error('QQ_REPLY_EMPTY');
      // Media preparation may take several seconds: discard stale unsolicited replies again before send.
      if (!direct && (contexts.revision(group) !== revision || !settings(group).allowUnmentioned)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
      const diningReplyIds: string[] = [];
      for (const [batchIndex, parts] of batches.entries()) {
        controller.signal.throwIfAborted();
        if (!allowedNow(job.message)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
        const quote = plan.replyToMessageId && contexts.get(group).some(m => m.messageId === plan.replyToMessageId)
          ? [{ type: 'reply', data: { id: plan.replyToMessageId } }] : [];
        sending = true;
        const outgoingParts: Segment[] = context.chatTarget && batchIndex === 0 ? [{ type: 'at', data: { qq: context.chatTarget.qq } }, { type: 'text', data: { text: ' ' } }, ...parts] : parts;
        let deliveredParts = outgoingParts;
        try { const deliveredId = await sendParts(group, outgoingParts.some(p => p.type === 'record') ? outgoingParts : [...quote, ...outgoingParts], plan.song ? `[歌曲片段] ${plan.song.title} — ${plan.song.artist}` : voiceText(plan.text)); if (deliveredId) diningReplyIds.push(deliveredId); }
        catch (error) {
          if (parts.some(p => p.type === 'image' || p.type === 'record') && /retcode=/.test(error instanceof Error ? error.message : '') && plan.text) {
            deliveredParts = [{ type: 'text', data: { text: (plan.song || plan.coverId) ? '歌曲语音未发送成功，请稍后再试。' : plan.text + '\n（媒体发送未完成，先用文字回复。）' } }];
            await sendParts(group, deliveredParts);
            if (plan.song || plan.coverId) break;
          } else throw error;
        }
        media.sent(group, plan, deliveredParts);
      }
      if (plan.diningRecommendations?.length) memory.offerDining(group, job.message.userId, plan.diningRecommendations, diningReplyIds);
      g.activity.lastReplyAt = Date.now(); g.activity.lastRequester = context.chatTarget?.qq ?? job.message.userId;
      memory.interacted(group, job.message.userId);
      if (context.chatTarget) memory.interacted(group, context.chatTarget.qq);
      if (!direct) g.activity.proactiveAt.push(Date.now());
      receipts.entries[id] = { at: Date.now(), status: 'sent' }; persistReceipts();
      console.log(`[QQ] V2 sent trigger=${job.trigger} group=${group} source=${job.message.messageId}`);
      if (favorites && !context.chatTarget && !cardReply) void favorites.collect(plan, context.messages, group, job.message.userId, job.message.messageId);
    } catch (error) {
      if (!sending && !allowedNow(job.message)) {
        receipts.entries[id] = { at: Date.now(), status: 'ignored' };
        try { persistReceipts(); } catch { /* never replay a task cancelled by the time policy */ }
        console.log(`[QQ] peak_hours status=cancelled_unmentioned group=${group}`);
        return;
      }
      receipts.entries[id] = { at: Date.now(), status: 'failed_or_unknown' };
      try { persistReceipts(); } catch { /* fail closed: do not repeat this task in the current process */ }
      const failure = classifyQQFailure(timedOut ? new Error('timeout') : error);
      const stage = sending ? 'send_unknown' : 'generation_failed';
      lastError = { at: Date.now(), code: failure.code, httpStatus: failure.httpStatus, stage };
      console.warn(`[QQ] V2 status=${stage} code=${failure.code} http=${failure.httpStatus ?? 'none'} group=${group}`);
      if (direct && !sending && !stopped && allowedNow(job.message) && (!controller.signal.aborted || (forceReply && timedOut))) {
        try { await sendParts(group, [{ type: 'text', data: { text: failure.userMessage } }]); } catch { /* no blind resend */ }
      }
    } finally { clearTimeout(timeout); controller.abort(); runtime(); }
  }
  async function command(event: GroupEvent, message: ContextMessage): Promise<boolean> {
    if (!allowedNow(message)) return true;
    const text = memoryCommand(message.text) ?? message.text;
    if (!text.startsWith('/')) return false;
    const args = text.split(/\s+/), name = args[0];
    if (!['/qq-status', '/qq-mode', '/qq-voice', '/qq-stickers', '/my-reminders', '/forget-me', '/reset', '/reset-group-context', '/my-memory', '/memory', '/remember', '/memory-delete'].includes(name)) return false;
    const group = message.groupId, user = message.userId;
    const now = Date.now(), key = `${group}:${user}`;
    if (!alwaysReply(user) && now - (commandAt.get(key) ?? 0) < 2000) return true;
    commandAt.set(key, now);
    const admin = config.toolAccess.ownerQQs.includes(user) || ['owner', 'admin'].includes(event.sender?.role ?? '');
    const own = ['/my-reminders', '/forget-me', '/reset', '/my-memory', '/memory', '/remember', '/memory-delete'].includes(name);
    let reply = '此命令仅机器人主人或本群管理员可用。';
    if (admin || own) {
      const g = work(group);
      if (name === '/qq-status') reply = `V2自然群聊 | ${peakHoursState(config).peak ? '高峰仅@回复（主人也需@）' : (config.conversation.alwaysReplyQQs.length ? '空闲自然接话（有必回复名单）' : '空闲低频接话（所有成员同规则）')} | 最近${contexts.get(group).length}/10条 | 主动接话${settings(group).allowUnmentioned ? '开' : '关'} | 语音${settings(group).voiceMode}\nMCP：${mcpManager.status().servers.join('、') || '初始化中'}\n表情${media.status().stickers}张 | 语音状态${media.status().voice}\n群提醒调度运行中 | 成员长期记忆${memory.status().enabled ? '开' : '关或不可用'}`;
      else if (name === '/qq-stickers') { await favorites?.refresh(true); reply = `当前可用QQ收藏表情${favorites?.count() ?? 0}张；收藏的是机器人QQ账号里的表情。`; }
      else if (name === '/my-reminders') reply = tasks.list(group, user);
      else if (name === '/my-memory') reply = memory.describe(group, user);
      else if (name === '/remember') { g.controller?.abort(); reply = memory.remember(group, user, message.displayName, message.messageId, text.slice(name.length).trim()); }
      else if (name === '/memory-delete') { g.controller?.abort(); const ids=memory.itemSources(group,user,args[1]??''); reply = memory.deleteItem(group, user, args[1] ?? ''); history.removeMany(group,ids); clearHistoryCardCache(group,user); }
      else if (name === '/memory' && args[1] === 'on') { reply = memory.resume(group, user); history.resume(group,user); }
      else if (name === '/forget-me' || name === '/reset' || (name === '/memory' && args[1] === 'off')) {
        g.controller?.abort(); contexts.forget(group, user); contexts.forget(group, selfQQ);
        const result = memory.forget(group, user); history.forget(group,user); clearHistoryCardCache(group,user);
        g.priority = g.priority.filter(j => j.message.userId !== user);
        for (const job of g.priority) if (job.snapshot) job.snapshot = job.snapshot.filter(m => m.userId !== user && !m.isSelf);
        g.explicit = g.explicit.filter(j => j.message.userId !== user);
        if (g.passive?.message.userId === user) g.passive = undefined;
        reply = result + '\n已清除当前窗口中你的消息和机器人的旧回复，避免从回复中复述旧信息；不会删除QQ原消息或取消已设置的提醒。';
      } else if (name === '/reset-group-context') {
        g.controller?.abort(); contexts.forget(group); g.priority = []; g.explicit = []; g.passive = undefined;
        reply = '已清空本群当前对话窗口。';
      } else if (name === '/qq-mode' && ['mention', 'social'].includes(args[1])) {
        const old = overrides[group];
        overrides[group] = { ...old, allowUnmentioned: args[1] === 'social' };
        try { writeJSON(overrideFile, overrides); } catch (error) { if (old) overrides[group] = old; else delete overrides[group]; throw error; }
        reply = args[1] === 'social' ? '本群已开启自然接话。' : '本群已暂停自主插话；@、名字呼叫和明确追问仍可使用。';
      } else if (name === '/qq-voice' && ['off', 'auto', 'requested'].includes(args[1])) {
        const old = overrides[group];
        overrides[group] = { ...old, voiceMode: args[1] as 'off' | 'auto' | 'requested' };
        try { writeJSON(overrideFile, overrides); } catch (error) { if (old) overrides[group] = old; else delete overrides[group]; throw error; }
        reply = `本群语音模式已设为${args[1]}。`;
      } else reply = '用法：/qq-mode social|mention；/qq-voice auto|requested|off；/memory on|off；/my-memory；/remember 我叫小吴；/memory-delete 条目ID';
    }
    if (allowedNow(message)) await sendParts(group, [{ type: 'text', data: { text: reply } }]); runtime(); return true;
  }
  function receive(value: Record<string, unknown>): void {
    if (stopped) return;
    if (value.post_type === 'notice' && value.notice_type === 'group_recall') {
      if (allowed.has(String(value.group_id))) {
        const group = String(value.group_id), recalled = String(value.message_id);
        memory.recalled(group, recalled); history.recalled(group,recalled); clearGroupHistoryCardCache(group);
        const active=groups.get(group); if(active?.activeJob&&memberCardRequest(active.activeJob.message,selfQQ,active.activeJob.trigger !== 'proactive'))active.controller?.abort();
        contexts.remove(group, recalled);
        const g = groups.get(group);
        if (g) { g.priority = g.priority.filter(j => j.message.messageId !== recalled); for (const j of g.priority) if (j.snapshot) j.snapshot = j.snapshot.filter(m => m.messageId !== recalled); }
      }
      return;
    }
    if (!['message', 'message_sent'].includes(String(value.post_type)) || value.message_type !== 'group') return;
    const event = value as unknown as GroupEvent;
    if (![event.self_id, event.group_id, event.user_id].every(id => /^\d{5,15}$/.test(String(id))) || !/^-?\d+$/.test(String(event.message_id)) || !Array.isArray(event.message)
      || !event.message.every(p => p && typeof p.type === 'string' && p.data && typeof p.data === 'object')) return;
    const group = String(event.group_id);
    if (!allowed.has(group)) return;
    selfQQ = String(event.self_id);
    const message = normalizeEvent(event);
    if (!contexts.add(message) || message.isSelf || receipts.entries[`${group}:${message.messageId}`]) return;
    // Connection backlog is context only, never a fresh command or side-effect request.
    if (Date.now() - message.timestamp > 120000 || message.timestamp - Date.now() > 60000) return;
    if (config.mode !== 'echo') { memory.observe(message); if(memory.canRemember(group,message.userId)) { try { history.add(message); } catch { console.warn('[QQ] history status=write_error'); } } }
    enforcePeakHours();
    if (!allowedNow(message)) return;
    if (message.text.startsWith('/') || memoryCommand(message.text)) {
      void command(event, message).then(handled => { if (!handled) accept(); }).catch(() => console.warn('[QQ] command status=failed'));
    } else accept();
    function accept(): void {
      if (!allowedNow(message)) return;
      const g = work(group), trigger = triggerFor(message, selfQQ, contexts.get(group), g.activity, config);
      const job = { message, trigger, at: Date.now() };
      if (alwaysReply(message.userId)) g.priority.push({ ...job, snapshot: contexts.get(group) });
      else if (trigger !== 'proactive') {
        if (g.explicit.length < 8) g.explicit.push(job);
      } else g.passive = job;
      queue(group);
    }
  }
  // Configure every fallible local resource before creating timers or a network connection.
  persistReceipts();
  client = new OneBotClient(config.wsUrl, config.token, receive, value => { connected = value; qqOnline = false; connectionVersion++; runtime(); if (value) { void checkOnline(); void favorites?.refresh(true); } });
  tasks = new QQTasks(directory, allowed, () => connected && qqOnline && Date.now() - onlineCheckedAt < 45000 && !stopped, sendReminder, config.reminders.lateDeliveryGraceSeconds, config.reminders.maxPendingPerUser);
  runtime();
  const timer = setInterval(() => { runtime(); void checkOnline(); if (connected) void favorites?.refresh(); void memory.tick(); }, 15000); timer.unref();
  enforcePeakHours(); schedulePeakCheck();
  try { client.start(); } catch (error) { clearInterval(timer); if (peakTimer) clearTimeout(peakTimer); memory.stop(); favorites?.stop(); tasks.stop(); throw error; }
  console.log(`[QQ] V2 started groups=${allowed.size} context=10 ownerCount=${config.toolAccess.ownerQQs.length} proactive=${config.conversation.allowUnmentioned} vision=${nativeQQVisionEnabled() ? 'deepseek-native' : 'tool'} memory=${memory.status().enabled ? 'on' : 'off'}`);
  return () => {
    stopped = true; clearInterval(timer); if (peakTimer) clearTimeout(peakTimer); ready.clear();
    for (const g of groups.values()) { if (g.timer) clearTimeout(g.timer); g.controller?.abort(); g.priority = []; g.explicit = []; g.passive = undefined; }
    memory.stop(); favorites?.stop(); tasks.stop(); client.stop(); connected = false; runtime();
  };
}
