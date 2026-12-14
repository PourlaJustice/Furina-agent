import type { V2Config } from './config';
import type { OneBotClient } from './onebot-client';
import type { QQMemberMemory } from './member-memory';
import type { QQMemberHistory } from './member-history';
import { resolveMemberHint, type CardRequest } from './member-card';
import { summarizeHistoryCard } from './history-card-summary';
import { withAbort } from './with-abort';

type CardServices = {
  client: OneBotClient;
  gateway: V2Config['gateway'];
  memory: QQMemberMemory;
  history: QQMemberHistory;
};

// An optional nickname that matches no member falls through to ordinary chat.
export async function buildMemberCardReply(
  request: CardRequest, group: string, signal: AbortSignal,
  { client, gateway, memory, history }: CardServices,
): Promise<string | undefined> {
  if (request.error) return request.error;
  let target = request.target;
  let name: string | undefined;
  if (request.targetHint) {
    try {
      const members = await withAbort(client.call('get_group_member_list', { group_id: group, no_cache: true }, 8000), signal);
      if (!Array.isArray(members)) throw Error('MEMBER_LIST_INVALID');
      const found = resolveMemberHint(request.targetHint, members);
      if (!found.target) return request.optionalMatch && found.unmatched ? undefined : found.error;
      target = found.target;
      name = found.name;
    } catch {
      signal.throwIfAborted();
      return request.optionalMatch ? undefined : '本次未能读取群成员名单，请真正@要查看的成员后重试。';
    }
  }
  if (!target) return;
  if (!memory.canRemember(group, target)) return memory.card(group, target);
  try {
    const coverage = await history.sync(group,
      params => withAbort(client.call('get_group_msg_history', params, 10000), signal), signal, gateway);
    signal.throwIfAborted();
    const evidence = memory.historicalEvidence(group, target, history.member(group, target));
    const card = memory.historicalCard(group, target, evidence, coverage);
    if (!evidence.length) return card;
    const summary = await summarizeHistoryCard(group, target, evidence, signal);
    signal.throwIfAborted();
    if (!memory.canRemember(group, target)) return memory.card(group, target);
    if (summary.text) {
      const title = name || evidence.at(-1)?.displayName || target;
      const saved = memory.saveHistoricalCard(group, target, title, summary.text, summary.sourceMessageIds);
      if (!saved) console.warn('[QQ] history_card status=persist_failed group=' + group + ' member=' + target);
      return summary.text.replace(/^【[^\n]*的群聊角色卡】/, () => '【' + title + '的群聊角色卡】') + memory.cardExtras(group, target);
    }
    if (!summary.failureMessage) return '这次还没有足够的具体发言来整理这位成员的角色卡。';
    return memory.hasCardData(group, target) ? memory.card(group, target) + '\n\n' + summary.failureMessage : summary.failureMessage;
  } catch {
    signal.throwIfAborted();
    return memory.card(group, target);
  }
}
