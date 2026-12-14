import { createCommands } from './commands';
import { AFFINITY_FOOTER, QQAffinity } from './affinity';
import { suppliedDiningPlace, type DiningOptions } from './dining-location';
import { activeAffinityList, estimateHistoryAffinity } from './affinity-history';
import { createMentionRecovery, isStatusCommand } from './mention-recovery';
import { readSnowLumaRecentMessages } from './snowluma-history';
import { DailyStickerCollector } from './daily-stickers';
import { imagePrompt } from './image-generation';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { app } from 'electron';
import { z } from 'zod';
import { mcpManager } from '../ai/mcp';
import { overridesSchema, parseV2Config } from './config';
import { OneBotClient } from './onebot-client';
import { GroupContext, normalizeEvent, type ContextMessage, type GroupEvent, type Segment } from './group-context';
import { canEvaluate, newActivity, reserveReply, triggerFor, type GroupActivity, type Trigger } from './reply-policy';
import { QQTasks, type QQReminder } from './reminder-tools';
import { QQMedia, voiceText } from './media';
import { decideParticipation, judgeAffinity, summarizeMemberMemory } from './social-agent';
import { readJSON, writeJSON } from './storage';
import type { QQInvocation } from './tool-bridge';
import { routeReply } from './reply-router';
import { classifyQQFailure } from './failure';
import { nativeQQVisionEnabled } from './vision';
import { QQFavoriteStickers } from './favorite-stickers';
import { StickerGalleryHistory, stickerGalleryRequest } from './sticker-gallery';
import { allowedByPeakHours, peakHoursState } from './peak-hours';
import { QQMemberMemory, memoryCommand } from './member-memory';
import { memberCardRequest } from './member-card';
import { QQMemberHistory } from './member-history';
import { clearGroupHistoryCardCache } from './history-card-summary';

type Job = { message: ContextMessage; trigger: Trigger; at: number; snapshot?: ContextMessage[] };
type GroupWork = { activity: GroupActivity; priority: Job[]; explicit: Job[]; passive?: Job; timer?: ReturnType<typeof setTimeout>; firstAt: number; busy: boolean; activeJob?: Job; controller?: AbortController };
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
  const galleryHistory = new StickerGalleryHistory();
  const groups = new Map<string, GroupWork>();
  const ready = new Set<string>();
  const commandAt = new Map<string, number>();
  const diningPending = new Map<string, { options: DiningOptions; replyId: string; until: number }>();
  const configStamp = createHash('sha256').update(JSON.stringify(raw)).digest('hex');
  let stopped = false, connected = false, qqOnline = false, selfQQ = '', running = 0;
  let connectionVersion = 0, checkingVersion: number | undefined, onlineCheckedAt = 0;
  const memory = new QQMemberMemory(directory, config, () => !stopped && connected && qqOnline && config.mode !== 'echo' && !peakHoursState(config).peak, summarizeMemberMemory);
  const affinity = new QQAffinity(directory, config, judgeAffinity, (group, user) => memory.canRemember(group, user),
    (group, user) => memory.affinityCardInterests(group, user));
  const history = new QQMemberHistory(path.join(directory, 'group-history'), config.allowedGroups,
    (group, user) => memory.canRemember(group, user));
  const affinityHistory = {
    state: config.mode === 'echo' || !config.conversation.memberMemory.enabled ? 'disabled' : 'waiting',
    groups: 0, failedGroups: 0, messages: 0, members: 0, updated: 0, points: 0,
  };
  const client = new OneBotClient(config.wsUrl, config.token, receive, value => {
    connected = value;
    qqOnline = false;
    onlineCheckedAt = 0;
    connectionVersion++;
    runtime();
    if (value) void checkOnline();
  });
  const call = client.call.bind(client);
  const stickers = config.media.stickers;
  const favorites: QQFavoriteStickers | undefined = stickers.source === 'local' ? undefined : new QQFavoriteStickers(
    config, call, () => !peakHoursState(config).peak,
    id => dailyStickers?.recordConfirmed(id),
    () => !stickers.dailyCollect || (!dailyStickers?.isBusy() && (dailyStickers?.status().completed ?? 0) < 2),
  );
  const dailyStickers: DailyStickerCollector | undefined = favorites ? new DailyStickerCollector({
    directory, call,
    enabled: stickers.enabled && stickers.autoCollect && stickers.dailyCollect,
    canRun: () => !stopped && connected && qqOnline && config.mode === 'agent' && !peakHoursState(config).peak && !favorites.isBusy(),
    remember: (data, description, tags) => favorites.rememberDaily(data, description, tags),
  }) : undefined;
  const media = new QQMedia(config, favorites);
  const receiveStats = { liveGroupEvents: 0, recoveryChecks: 0, recovered: 0, commandsSent: 0, recoveryErrors: 0 };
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
      writeJSON(runtimeFile, { version: 2, conversationVersion: 2, lolAnalysisVersion: 3, sportsResearchVersion: 4, imageGenerationVersion: 1, pid: process.pid, updatedAt: Date.now(), mode: config.mode, connected: connected && qqOnline, wsConnected: connected, moduleStamp, configStamp,
        receiveStats, contextMessages: 10, groups: config.allowedGroups, peakHours: peakHoursState(config), lastError, capabilities: { affinityVersion: '3.5', affinityHistory, diningFollowupVersion: 1, dailyStickers: dailyStickers?.status(), mcp: mcpManager.status(), media: media.status(), reminders: !stopped, memory: memory.status() } });
    } catch { console.warn('[QQ] V2 runtime status=write_error'); }
  }
  async function seedAffinityHistory(bot: string): Promise<void> {
    if (affinityHistory.state !== 'waiting') return;
    affinityHistory.state = 'running';
    for (const group of allowed) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (stopped) return;
      try {
        const evidence = estimateHistoryAffinity(group, bot, history.affinityRows(group, bot));
        const saved = affinity.applyHistoryBaselines(group, evidence.scores);
        affinityHistory.groups++;
        affinityHistory.messages += evidence.messages;
        affinityHistory.members += evidence.scores.size;
        affinityHistory.updated += saved.updated;
        affinityHistory.points += saved.points;
      } catch {
        affinityHistory.failedGroups++;
        console.warn('[QQ] affinity status=history_group_unavailable');
      }
    }
    affinityHistory.state = affinityHistory.failedGroups ? 'partial' : 'done';
    runtime();
  }
  async function checkOnline(): Promise<void> {
    const version = connectionVersion;
    if (!connected || stopped || checkingVersion === version) return;
    checkingVersion = version;
    try {
      const [status, info, gateway] = await Promise.all([
        client.call('get_status', {}) as Promise<{ online?: boolean }>,
        client.call('get_login_info', {}) as Promise<{ user_id?: unknown }>,
        config.gateway === 'snowluma' ? client.call('get_version_info', {}) as Promise<{ app_name?: unknown }> : undefined,
      ]);
      if (version !== connectionVersion || stopped || !connected) return;
      qqOnline = status.online === true && /^\d{5,15}$/.test(String(info.user_id))
        && (!config.expectedBotQQ || String(info.user_id) === config.expectedBotQQ)
        && (config.gateway !== 'snowluma' || gateway?.app_name === 'SnowLuma');
      if (qqOnline) {
        selfQQ = String(info.user_id);
        if (!onlineCheckedAt) void favorites?.refresh(true);
        void seedAffinityHistory(selfQQ);
      }
      onlineCheckedAt = Date.now();
    } catch { if (version === connectionVersion) qqOnline = false; }
    finally { if (checkingVersion === version) checkingVersion = undefined; runtime(); }
  }
  function work(group: string): GroupWork {
    if (!groups.has(group)) groups.set(group, { activity: newActivity(), priority: [], explicit: [], firstAt: 0, busy: false });
    return groups.get(group)!;
  }
  function diningContinuation(message: ContextMessage): DiningOptions | undefined {
    const key = message.groupId + ':' + message.userId;
    const pending = diningPending.get(key);
    if (!pending) return;
    if (Date.now() >= pending.until) { diningPending.delete(key); return; }
    if (message.atQQs.some(qq => qq !== selfQQ)) return;
    if (message.replyToMessageId && message.replyToMessageId !== pending.replyId) return;
    const window = contexts.get(message.groupId);
    const i = window.findIndex(item => item.messageId === message.messageId);
    const direct = message.atQQs.includes(selfQQ) || message.replyToMessageId === pending.replyId;
    if (!direct && (i < 1 || window[i - 1].messageId !== pending.replyId)) return;
    return message.location || suppliedDiningPlace(message.text) ? pending.options : undefined;
  }
  async function sendParts(group: string, parts: Segment[], knownVoiceText?: string): Promise<string | undefined> {
    if (stopped) throw new Error('QQ_STOPPED');
    if (config.gateway === 'snowluma' && !qqOnline) throw new Error('QQ_GATEWAY_NOT_READY');
    const response = await client.call('send_group_msg', { group_id: group, message: parts }, parts.some(p => p.type === 'image' || p.type === 'record') ? 60000 : 15000) as { message_id?: unknown };
    if (response?.message_id !== undefined) {
      const id = String(response.message_id);
      const ownMessage = normalizeEvent({ post_type: 'message', message_type: 'group', self_id: selfQQ || '0', user_id: selfQQ || '0', group_id: group, message_id: id, time: Math.floor(Date.now() / 1000), message: parts, sender: { nickname: '芙宁娜' } });
      if (knownVoiceText && parts.some(p => p.type === 'record')) ownMessage.text = '[自己发出的语音内容] ' + knownVoiceText;
      if (keepAffinityContext(ownMessage)) contexts.add(ownMessage);
      return id;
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
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, imagePrompt(job.message.text) !== undefined ? 175000 : 110000);
    let sending = false;
    try {
      if (stopped || !allowedNow(job.message) || (!forceReply && Date.now() - job.at > 120000) || receipts.entries[id]) return;
      const request = direct && config.mode !== 'echo' ? stickerGalleryRequest(job.message.text) : undefined;
      const lastPreview = request && galleryHistory.find(group, job.message.userId, job.message.replyToMessageId);
      const galleryRequest = request && (!request.needsContext || lastPreview) ? request : undefined;
      const window = forceReply ? job.snapshot ?? [job.message] : contexts.get(group);
      // A queued message outside the ten-message window must not be secretly added as an eleventh message.
      if (!galleryRequest && !window.some(m => m.messageId === job.message.messageId)) return;
      const revision = contexts.revision(group);
      const context: QQInvocation = { groupId: group, requesterQQ: job.message.userId, sourceMessageId: job.message.messageId, trigger: job.trigger, signal: controller.signal, messages: window, forceReply, memberMemory: memory.context(group, job.message.userId, window), diningPreferences: memory.preferredDining(group, job.message.userId) };
      context.diningFollowup = diningContinuation(job.message);
      if (!direct) {
        if (!canEvaluate(job.message, g.activity, config, settings(group).allowUnmentioned)) return;
        g.activity.lastEvaluationAt = Date.now();
        if (!await decideParticipation(context, config.conversation.participationScoreThreshold)) return;
        if (contexts.revision(group) !== revision) return;
      }
      if (!forceReply && !reserveReply(g.activity, job.message.userId)) return;
      receipts.entries[id] = { at: Date.now(), status: 'accepted' };
      try { persistReceipts(); } catch (error) { delete receipts.entries[id]; throw error; }
      const { plan, preview, textOnly } = await routeReply(context, job.message, selfQQ, galleryRequest, {
        config, client, tasks, memory, history, favorites, media, galleryHistory, affinity,
      });
      controller.signal.throwIfAborted();
      if (!allowedNow(job.message)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
      if (forceReply) { plan.action = 'reply'; if (!plan.text.trim() && !plan.stickerId && !plan.song) plan.text = '我在听，你继续说。'; }
      if (!direct && (contexts.revision(group) !== revision || !settings(group).allowUnmentioned)) {
        receipts.entries[id] = { at: Date.now(), status: 'ignored' }; persistReceipts(); return;
      }
      if (plan.action !== 'reply') { receipts.entries[id] = { at: Date.now(), status: 'ignored' }; persistReceipts(); return; }
      const affinityDialogue = plan.keepDialogue && !plan.song && !plan.generatedImage &&
        (!plan.replyToMessageId || plan.replyToMessageId === job.message.messageId);
      if (affinityDialogue && affinity.directedAttack(job.message, selfQQ, config.conversation.aliases, window)) {
        const score = context.affinity?.score ?? 0;
        plan.text = score <= -15 ? '这种废话我听够了。省省吧，有正事就说正事。'
          : score < 0 ? '嘴上倒是挺忙。你要问什么就直接问。'
            : '这句话有点伤人。咱们好好说，有事我还是愿意听。';
        plan.voice = false;
        plan.stickerId = undefined;
      }
      if (context.chatTarget) {
        plan.collectSticker = undefined;
        plan.action = 'reply'; plan.voice = false; plan.replyToMessageId = undefined;
        if (!plan.text.trim()) plan.text = '咳，来聊两句吧！你今天有什么想分享的吗？';
      }
      // The opening is text so a genuine QQ @ can accompany it reliably.
      const batches = context.chatTarget || textOnly
        ? [[{ type: 'text', data: { text: plan.text } }] as Segment[]]
        : await media.prepare(group, plan, job.message.text, settings(group).voiceMode, controller.signal);
      if (!batches.length) throw new Error('QQ_REPLY_EMPTY');
      // Media preparation may take several seconds: discard stale unsolicited replies again before send.
      if (!direct && (contexts.revision(group) !== revision || !settings(group).allowUnmentioned)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
      const diningReplyIds: string[] = [];
      for (const [batchIndex, parts] of batches.entries()) {
        controller.signal.throwIfAborted();
        if (!allowedNow(job.message)) { receipts.entries[id].status = 'ignored'; persistReceipts(); return; }
        const dialogue = parts.filter(part => part.type === 'text').map(part => String(part.data.text ?? '')).join('').trim();
        const spoken = parts.some(part => part.type === 'record') ? voiceText(plan.text) : '';
        const actual = dialogue || spoken;
        const prepared = affinityDialogue && !context.chatTarget && batchIndex === 0 &&
          dialogue && parts.every(part => part.type === 'text')
          ? await affinity.prepareInline(job.message, selfQQ, config.conversation.aliases, window, actual, controller.signal)
          : undefined;
        controller.signal.throwIfAborted();
        if (stopped || !allowedNow(job.message) || (batchIndex === 0 && !direct &&
          (contexts.revision(group) !== revision || !settings(group).allowUnmentioned))) {
          receipts.entries[id].status = 'ignored'; persistReceipts(); return;
        }
        const quote = plan.replyToMessageId && contexts.get(group).some(m => m.messageId === plan.replyToMessageId)
          ? [{ type: 'reply', data: { id: plan.replyToMessageId } }] : [];
        sending = true;
        const outgoingParts: Segment[] = context.chatTarget && batchIndex === 0 ? [{ type: 'at', data: { qq: context.chatTarget.qq } }, { type: 'text', data: { text: ' ' } }, ...parts] : parts;
        let deliveredParts = outgoingParts;
        try {
          const withFooter = prepared ? [...outgoingParts, { type: 'text', data: { text: '\n\n' + prepared.notice.text } }] : outgoingParts;
          const deliveredId = await sendParts(group, outgoingParts.some(p => p.type === 'record') ? outgoingParts : [...quote, ...withFooter], plan.song ? `[歌曲片段] ${plan.song.title} — ${plan.song.artist}` : voiceText(plan.text));
          if (deliveredId) diningReplyIds.push(deliveredId);
          if (deliveredId && !stopped && !controller.signal.aborted && batchIndex === 0 &&
            (affinityDialogue || context.chatTarget) && actual) {
            affinity.delivered(job.message, selfQQ, config.conversation.aliases, window,
              deliveredId, actual, Date.now(), context.chatTarget?.qq, prepared, note => {
                if (stopped || !allowedNow(job.message)) return;
                void sendParts(group, [{ type: 'reply', data: { id: deliveredId } }, { type: 'text', data: { text: note } }])
                  .catch(() => console.warn('[QQ] affinity status=notice_send_failed'));
              });
          }
          if (deliveredId && plan.keepDialogue && !context.chatTarget) {
            const delivered = outgoingParts.find(part => part.type === 'text')?.data.text;
            if (typeof delivered === 'string') {
              try {
                history.addReply({
                  groupId: group, userId: selfQQ, messageId: deliveredId, displayName: '芙宁娜',
                  timestamp: Date.now(), isSelf: true, text: delivered, atQQs: [], media: [],
                }, job.message);
              } catch { console.warn('[QQ] history status=reply_archive_failed'); }
            }
          }
          if (preview && outgoingParts.some(p => p.type === 'image')) {
            galleryHistory.add(group, { ...preview, requester: job.message.userId, messageId: deliveredId });
          }
        }
        catch (error) {
          if (parts.some(p => p.type === 'image' || p.type === 'record') && /retcode=/.test(error instanceof Error ? error.message : '') && plan.text) {
            deliveredParts = [{ type: 'text', data: { text: plan.selectedFavorite ? '这张收藏表情未发送成功，请稍后再试。' : plan.generatedImage ? '图片已生成，但QQ图片发送失败，请稍后再试。' : (plan.song || plan.coverId) ? '歌曲语音未发送成功，请稍后再试。' : plan.text + '\n（媒体发送未完成，先用文字回复。）' } }];
            await sendParts(group, deliveredParts);
            if (plan.song || plan.coverId) break;
          } else throw error;
        }
        media.sent(group, plan, deliveredParts);
      }
      if (plan.diningRecommendations?.length) memory.offerDining(group, job.message.userId, plan.diningRecommendations, diningReplyIds);
      const diningReplyId = diningReplyIds[0];
      if (plan.diningFollowup !== undefined && diningReplyId) {
        const key = group + ':' + job.message.userId;
        const now = Date.now();
        for (const [id, pending] of diningPending) if (pending.until <= now) diningPending.delete(id);
        if (plan.diningFollowup) diningPending.set(key, { options: plan.diningFollowup, replyId: diningReplyId, until: now + 10 * 60000 });
        else diningPending.delete(key);
      }
      g.activity.lastReplyAt = Date.now(); g.activity.lastRequester = context.chatTarget?.qq ?? job.message.userId;
      memory.interacted(group, job.message.userId);
      if (context.chatTarget) memory.interacted(group, context.chatTarget.qq);
      if (!direct) g.activity.proactiveAt.push(Date.now());
      receipts.entries[id] = { at: Date.now(), status: 'sent' }; persistReceipts();
      console.log(`[QQ] V2 sent trigger=${job.trigger} group=${group} source=${job.message.messageId}`);
      if (favorites && !context.chatTarget && !textOnly) void favorites.collect(plan, context.messages, group, job.message.userId, job.message.messageId);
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
  async function executeCommand(command: NonNullable<ReturnType<typeof resolveCommand>>, message: ContextMessage): Promise<void> {
    const group = message.groupId, user = message.userId;
    const now = Date.now(), key = group + ':' + user;
    if (!alwaysReply(user) && now - (commandAt.get(key) ?? 0) < 2000) return;
    commandAt.set(key, now);
    const reply = await command.run();
    for (const text of typeof reply === 'string' ? [reply] : reply) {
      if (!allowedNow(message)) break;
      await sendParts(group, [{ type: 'text', data: { text } }]);
      receiveStats.commandsSent++;
      if (command.name === '/qq-status') console.log('[QQ] command sent group=' + group + ' source=' + message.messageId);
    }
    runtime();
  }
  function receive(value: Record<string, unknown>, recovered?: 'history'): void {
    if (!recovered && value.post_type === 'message' && value.message_type === 'group') receiveStats.liveGroupEvents++;
    if (stopped || (config.expectedBotQQ && String(value.self_id) !== config.expectedBotQQ)
      || ((config.expectedBotQQ || config.gateway) && !qqOnline)) return;
    if (value.post_type === 'notice' && value.notice_type === 'group_recall') {
      if (allowed.has(String(value.group_id))) {
        const group = String(value.group_id), recalled = String(value.message_id);
        affinity.recalled(group, recalled);
        for (const [id, pending] of diningPending) if (id.startsWith(group + ':') && pending.replyId === recalled) diningPending.delete(id);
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
    const age = Date.now() - message.timestamp;
    // Reject skewed future timestamps before dedup so recovery can reconsider them.
    if (age < (config.gateway === 'snowluma' ? -120000 : -60000)) return;
    if (!keepAffinityContext(message) || !contexts.add(message) || message.isSelf || receipts.entries[`${group}:${message.messageId}`]) return;
    // Connection backlog is context only.
    if (age > 120000) return;
    if (recovered) {
      receiveStats.recovered++;
      console.log(`[QQ] recovered group message group=${group} source=${message.messageId}`);
    }
    dailyStickers?.observe(message);
    if (config.mode !== 'echo') {
      memory.observe(message);
      if (memory.canRemember(group, message.userId)) {
        try { history.add(message); } catch { console.warn('[QQ] history status=write_error'); }
      }
    }
    enforcePeakHours();
    if (!allowedNow(message)) return;
    const status = config.gateway === 'snowluma' && isStatusCommand(message.text, config.conversation.aliases);
    const caption = message.text.replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*/, '');
    const affinityCommand = message.atQQs.includes(selfQQ) ? affinityRequest(caption) : undefined;
    const text = status ? '/qq-status' : affinityCommand ?? memoryCommand(message.text) ?? message.text;
    if (text.startsWith('/')) {
      const owner = config.toolAccess.ownerQQs.includes(message.userId);
      const admin = owner || ['owner', 'admin'].includes(event.sender?.role ?? '');
      const command = resolveCommand(text, message, admin, owner);
      if (command) {
        void executeCommand(command, message).catch(() => console.warn('[QQ] command status=failed'));
        return;
      }
    }
    const g = work(group);
    let trigger = triggerFor(message, selfQQ, contexts.get(group), g.activity, config);
    if (trigger === 'proactive' && diningContinuation(message)) trigger = 'followup';
    if (trigger === 'proactive' && config.mode !== 'echo' && message.replyToMessageId
      && galleryHistory.hasMessage(group, message.replyToMessageId) && stickerGalleryRequest(message.text)) trigger = 'reply';
    const job = { message, trigger, at: Date.now() };
    if (alwaysReply(message.userId)) g.priority.push({ ...job, snapshot: contexts.get(group) });
    else if (trigger !== 'proactive') {
      if (g.explicit.length < 8) g.explicit.push(job);
    } else g.passive = job;
    queue(group);
  }
  // Configure every fallible local resource before creating timers or a network connection.
  persistReceipts();
  const tasks = new QQTasks(directory, allowed, () => connected && qqOnline && Date.now() - onlineCheckedAt < 45000 && !stopped, sendReminder, config.reminders.lateDeliveryGraceSeconds, config.reminders.maxPendingPerUser);
  const resolveCommand = createCommands({
    memory, history, tasks, favorites, dailyStickers,
    affinity: (group, user) => affinity.describe(group, user),
    affinityStage: (group, user) => affinity.describe(group, user, true),
    affinityChanges: (group, user) => affinity.changes(group, user),
    activeAffinity(group) {
      try {
        return activeAffinityList(history.affinityRows(group, selfQQ), selfQQ, user => affinity.scoreForList(group, user));
      } catch {
        return '暂时读不到本群的聊天存档。';
      }
    },
    pauseAffinity: (group, user, pause) => affinity.setPaused(group, user, pause),
    reviewAffinity(group, user) {
      return affinity.review(group, user, id => {
        try { return history.member(group, user).find(message => message.messageId === id)?.text; }
        catch { return undefined; }
      });
    },
    clearAffinity: (group, user) => affinity.forget(group, user),
    status: group => `V2自然群聊 | 赛事联网v4（逐问更新） | 生图v1 | ${peakHoursState(config).peak ? '高峰仅@回复（主人也需@）' : (config.conversation.alwaysReplyQQs.length ? '空闲自然接话（有必回复名单）' : '空闲低频接话（所有成员同规则）')} | 最近${contexts.get(group).length}/10条 | 主动接话${settings(group).allowUnmentioned ? '开' : '关'} | 语音${settings(group).voiceMode}\nMCP：${mcpManager.status().servers.join('、') || '初始化中'}\n表情${media.status().stickers}张 | 语音状态${media.status().voice}\n群提醒调度运行中 | 成员长期记忆${memory.status().enabled ? '开' : '关或不可用'}`,
    updateSettings(group, patch) {
      const next = { ...overrides[group], ...patch };
      writeJSON(overrideFile, { ...overrides, [group]: next });
      overrides[group] = next;
    },
    cancel: group => work(group).controller?.abort(),
    clearContext(group, user) {
      const g = work(group);
      g.controller?.abort();
      contexts.forget(group, user);
      for (const key of diningPending.keys()) if (user ? key === group + ':' + user : key.startsWith(group + ':')) diningPending.delete(key);
      if (!user) {
        g.priority = [];
        g.explicit = [];
        g.passive = undefined;
        return;
      }
      contexts.forget(group, selfQQ);
      g.priority = g.priority.filter(job => job.message.userId !== user);
      for (const job of g.priority) {
        if (job.snapshot) job.snapshot = job.snapshot.filter(m => m.userId !== user && !m.isSelf);
      }
      g.explicit = g.explicit.filter(job => job.message.userId !== user);
      if (g.passive?.message.userId === user) g.passive = undefined;
    },
  });
  let lastLocalRecoveryWarning = 0;
  const recoverMentions = createMentionRecovery({
    groups: allowed,
    connection: () => !stopped && connected && qqOnline && selfQQ ? { botQQ: selfQQ, version: connectionVersion } : undefined,
    history: async (group, count) => {
      receiveStats.recoveryChecks++;
      if (config.gateway === 'snowluma') {
        try {
          const messages = readSnowLumaRecentMessages(app.getAppPath(), selfQQ, group, count);
          if (messages.length) return { messages };
        } catch (error) {
          receiveStats.recoveryErrors++;
          const now = Date.now();
          if (now - lastLocalRecoveryWarning > 60000) {
            lastLocalRecoveryWarning = now;
            const code = (error as NodeJS.ErrnoException)?.code;
            console.warn('[QQ] SnowLuma local history unavailable:', typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : 'unknown');
          }
        }
      }
      return client.call('get_group_msg_history', { group_id: Number(group), count }, 5000);
    },
    receive: event => {
      try { receive(event, 'history'); }
      catch { console.warn('[QQ] recovered group event handler failed'); }
    },
    onError: () => { receiveStats.recoveryErrors++; },
    futureToleranceSeconds: config.gateway === 'snowluma' ? 120 : 0,
    statusAliases: () => config.gateway === 'snowluma' && !peakHoursState(config).peak ? config.conversation.aliases : undefined,
  });
  runtime();
  const timer = setInterval(() => { runtime(); void checkOnline(); if (connected && qqOnline) { void dailyStickers?.tick(); if (!dailyStickers?.isBusy()) void favorites?.refresh(); } void memory.tick(); }, 15000); timer.unref();
  const recoveryTimer = setInterval(() => void recoverMentions(), config.gateway === 'snowluma' ? 5000 : 15000);
  recoveryTimer.unref();
  enforcePeakHours(); schedulePeakCheck();
  try { client.start(); } catch (error) { clearInterval(timer); clearInterval(recoveryTimer); if (peakTimer) clearTimeout(peakTimer); memory.stop(); favorites?.stop(); dailyStickers?.stop(); tasks.stop(); throw error; }
  console.log(`[QQ] V2 started groups=${allowed.size} context=10 ownerCount=${config.toolAccess.ownerQQs.length} proactive=${config.conversation.allowUnmentioned} vision=${nativeQQVisionEnabled() ? 'deepseek-native' : 'tool'} memory=${memory.status().enabled ? 'on' : 'off'}`);
  return () => {
    stopped = true; clearInterval(timer); clearInterval(recoveryTimer); if (peakTimer) clearTimeout(peakTimer); ready.clear();
    for (const g of groups.values()) { if (g.timer) clearTimeout(g.timer); g.controller?.abort(); g.priority = []; g.explicit = []; g.passive = undefined; }
    affinity.stop(); memory.stop(); favorites?.stop(); dailyStickers?.stop(); tasks.stop(); client.stop(); connected = false; runtime();
  };
}

function affinityRequest(caption: string): string | undefined {
  const text = caption.replace(/[？?。！!\s]+$/, '');
  if (/^(?:(?:查詢|查询|查看|查)(?:一下)?)?(?:本群)?(?:所有)?活[躍跃](?:群)?成[員员]的?好感度$/.test(text)) return '/affinity-active';
  if (/^(?:查(?:看)?(?:一下)?)?(?:我的)?好感度(?:是多少|多少)?$/.test(text)) return '/affinity';
  if (/^我们(?:现在)?(?:熟吗|是什么关系)$/.test(text)) return '/affinity stage';
  if (/^最近为什么变了$|^(?:我的)?好感度(?:最近)?(?:为什么变了|变化)$/.test(text)) return '/affinity changes';
  if (/^暂停(?:我的)?好感度$/.test(text)) return '/affinity off';
  if (/^恢复(?:我的)?好感度$/.test(text)) return '/affinity on';
  if (/^复核(?:我的)?扣分$|^刚才那句是引用[，, ]*扣错了$/.test(text)) return '/affinity review';
  if (/^(?:查|看).{1,40}(?:的好感度|好感度排行(?:榜)?)$/.test(text)) return '/affinity other';
}

function keepAffinityContext(message: ContextMessage): boolean {
  if (!message.isSelf || !AFFINITY_FOOTER.test(message.text)) return true;
  message.text = message.text.replace(AFFINITY_FOOTER, '').trim();
  message.textWithMentions = message.textWithMentions?.replace(AFFINITY_FOOTER, '').trim();
  return !!message.text || !!message.media.length;
}
