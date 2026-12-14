import type { GroupEvent } from './group-context';

const MAX_AGE_SECONDS = 90;
const PAGE_SIZE = 20;

export function isStatusCommand(text: string, aliases: readonly string[]): boolean {
  if (text === '/qq-status') return true;
  const match = /^[@＠]([^\r\n]{1,60}?)\s+\/qq-status$/.exec(text);
  return !!match && aliases.some(alias => alias && match[1].startsWith(alias));
}

export function recoverGroupMentions(
  response: unknown, group: string, botQQ: string, since: number, now: number,
  options: { futureToleranceSeconds?: number; statusAliases?: readonly string[] } = {},
): GroupEvent[] {
  const messages = (response as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.flatMap((value): GroupEvent[] => {
    const message = value as GroupEvent | null;
    if (!message || message.message_type !== 'group' || String(message.group_id) !== group ||
        String(message.user_id) === botQQ || (message.self_id != null && String(message.self_id) !== botQQ) ||
        typeof message.time !== 'number' || !Number.isFinite(message.time) ||
        message.time <= since || message.time < now - MAX_AGE_SECONDS || message.time > now + (options.futureToleranceSeconds ?? 0) ||
        !/^-?\d+$/.test(String(message.message_id)) || !/^\d{5,15}$/.test(String(message.user_id)) ||
        !Array.isArray(message.message) || !message.message.every(part => part && typeof part.type === 'string' && part.data && typeof part.data === 'object')) return [];
    const mentioned = message.message.some(part => part.type === 'at' && String(part.data.qq) === botQQ);
    const text = message.message.filter(part => part.type === 'text').map(part => String(part.data.text ?? '')).join('').trim();
    if (!mentioned && (!options.statusAliases || !isStatusCommand(text, options.statusAliases))) return [];
    return [{ ...message, self_id: botQQ, post_type: 'message' }];
  }).sort((a, b) => a.time! - b.time!);
}

export function createMentionRecovery(options: {
  groups: ReadonlySet<string>;
  connection: () => { botQQ: string; version: number } | undefined;
  history: (group: string, count: number) => Promise<unknown>;
  receive: (event: GroupEvent) => void;
  onError?: () => void;
  futureToleranceSeconds?: number;
  statusAliases?: () => readonly string[] | undefined;
}): () => Promise<void> {
  const since = Math.floor(Date.now() / 1000);
  let running = false;
  const groups = [...options.groups];
  let cursor = 0;
  return async () => {
    const connection = options.connection();
    if (running || !connection || groups.length === 0) return;
    running = true;
    const sameConnection = () => {
      const current = options.connection();
      return current?.version === connection.version && current.botQQ === connection.botQQ;
    };
    try {
      const batch = Array.from({ length: Math.min(groups.length, 6) }, () => {
        const group = groups[cursor];
        cursor = (cursor + 1) % groups.length;
        return group;
      });
      for (let index = 0; index < batch.length && sameConnection(); index += 2) {
        const outcomes = await Promise.allSettled(batch.slice(index, index + 2).map(async group => {
          const result = await options.history(group, PAGE_SIZE);
          if (!sameConnection()) return;
          for (const event of recoverGroupMentions(result, group, connection.botQQ, since, Math.floor(Date.now() / 1000), {
            futureToleranceSeconds: options.futureToleranceSeconds,
            statusAliases: options.statusAliases?.(),
          })) {
            options.receive(event);
          }
        }));
        for (const outcome of outcomes) if (outcome.status === 'rejected') options.onError?.();
      }
    } finally { running = false; }
  };
}
