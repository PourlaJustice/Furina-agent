import type { V2Config } from './config';
import type { ContextMessage } from './group-context';
import type { QQMemberMemory } from './member-memory';
import type { QQMemberHistory } from './member-history';
import type { QQTasks } from './reminder-tools';
import type { QQFavoriteStickers } from './favorite-stickers';
import type { DailyStickerCollector } from './daily-stickers';
import { clearHistoryCardCache } from './history-card-summary';

type CommandServices = {
  memory: QQMemberMemory;
  history: QQMemberHistory;
  tasks: QQTasks;
  favorites?: QQFavoriteStickers;
  dailyStickers?: DailyStickerCollector;
  affinity: (group: string, user: string) => string;
  affinityStage: (group: string, user: string) => string;
  affinityChanges: (group: string, user: string) => string;
  activeAffinity: (group: string) => string | string[];
  pauseAffinity: (group: string, user: string, pause: boolean) => string;
  reviewAffinity: (group: string, user: string) => string;
  clearAffinity: (group: string, user: string) => void;
  status(group: string): string;
  updateSettings(group: string, patch: V2Config['groupOverrides'][string]): void;
  cancel(group: string): void;
  clearContext(group: string, user?: string): void;
};

type CommandInput = {
  group: string;
  user: string;
  message: ContextMessage;
  arg: string;
  body: string;
};

type Command = {
  access: 'member' | 'admin' | 'owner';
  handle(input: CommandInput): string | string[] | Promise<string | string[]>;
};

export function createCommands(services: CommandServices) {
  const { memory, history, favorites, dailyStickers } = services;
  function forget({ group, user }: CommandInput): string {
    services.clearContext(group, user);
    const result = memory.forget(group, user);
    services.clearAffinity(group, user);
    history.forget(group, user);
    clearHistoryCardCache(group, user);
    return result + '\n已清除当前窗口中你的消息和机器人的旧回复，避免从回复中复述旧信息；不会删除QQ原消息或取消已设置的提醒。';
  }

  // Each command declares its own access level. Aliases share the same handler.
  const commands = new Map<string, Command>([
    ['/qq-status', { access: 'admin', handle: ({ group }) => services.status(group) }],
    ['/qq-stickers', { access: 'admin', handle: async () => {
      await favorites?.refresh(true);
      const daily = dailyStickers?.status();
      const progress = daily ? '\n北京时间今日收藏：' + daily.completed + '/2；' + daily.state : '';
      return '当前可用QQ收藏表情' + (favorites?.count() ?? 0) + '张；收藏的是机器人QQ账号里的表情。' + progress;
    } }],
    ['/qq-mode', { access: 'admin', handle: ({ group, arg }) => {
      if (arg !== 'mention' && arg !== 'social') return '用法：/qq-mode social|mention';
      services.updateSettings(group, { allowUnmentioned: arg === 'social' });
      return arg === 'social' ? '本群已开启自然接话。' : '本群已暂停自主插话；@、名字呼叫和明确追问仍可使用。';
    } }],
    ['/qq-voice', { access: 'admin', handle: ({ group, arg }) => {
      if (arg !== 'auto' && arg !== 'requested' && arg !== 'off') return '用法：/qq-voice auto|requested|off';
      services.updateSettings(group, { voiceMode: arg });
      return '本群语音模式已设为' + arg + '。';
    } }],
    ['/reset-group-context', { access: 'admin', handle: ({ group }) => {
      services.clearContext(group);
      return '已清空本群当前对话窗口。';
    } }],
    ['/my-reminders', { access: 'member', handle: ({ group, user }) => services.tasks.list(group, user) }],
    ['/my-memory', { access: 'member', handle: ({ group, user }) => memory.describe(group, user) }],
    ['/affinity-active', { access: 'owner', handle: ({ group }) => services.activeAffinity(group) }],
    ['/affinity', { access: 'member', handle: ({ group, user, arg }) => {
      if (arg === 'stage') return services.affinityStage(group, user);
      if (arg === 'changes') return services.affinityChanges(group, user);
      if (arg === 'off' || arg === 'on') return services.pauseAffinity(group, user, arg === 'off');
      if (arg === 'review') return services.reviewAffinity(group, user);
      if (arg) return '好感度只供本人查询。用法 /affinity [stage|changes|off|on|review]';
      return services.affinity(group, user);
    } }],
    ['/remember', { access: 'member', handle: ({ group, user, message, body }) => {
      services.cancel(group);
      return memory.remember(group, user, message.displayName, message.messageId, body);
    } }],
    ['/memory-delete', { access: 'member', handle: ({ group, user, arg }) => {
      services.cancel(group);
      const ids = memory.itemSources(group, user, arg);
      const result = memory.deleteItem(group, user, arg);
      history.removeMany(group, ids);
      clearHistoryCardCache(group, user);
      return result;
    } }],
    ['/forget-me', { access: 'member', handle: forget }],
    ['/reset', { access: 'member', handle: forget }],
    ['/memory', { access: 'member', handle: input => {
      if (input.arg === 'off') return forget(input);
      if (input.arg !== 'on') return '用法：/memory on|off';
      const result = memory.resume(input.group, input.user);
      history.resume(input.group, input.user);
      return result;
    } }],
  ]);

  return (text: string, message: ContextMessage, admin: boolean, owner = false) => {
    const [name, arg = ''] = text.split(/\s+/, 2);
    const command = commands.get(name);
    if (!command) return;
    const input = { group: message.groupId, user: message.userId, message, arg, body: text.slice(name.length).trim() };
    return {
      name,
      run: () => {
        if (command.access === 'owner' && !owner) return '活跃成员好感度清单仅机器人管理账号可查询。';
        if (command.access === 'admin' && !admin) return '此命令仅机器人主人或本群管理员可用。';
        return command.handle(input);
      },
    };
  };
}
