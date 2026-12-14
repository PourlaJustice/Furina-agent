import type { V2Config } from './config';
import type { QQFavoriteStickers } from './favorite-stickers';
import type { ContextMessage } from './group-context';
import type { QQMedia, ReplyPlan } from './media';
import type { QQMemberHistory } from './member-history';
import type { QQMemberMemory } from './member-memory';
import type { OneBotClient } from './onebot-client';
import type { QQTasks } from './reminder-tools';
import type { StickerGalleryHistory, StickerGalleryRequest } from './sticker-gallery';
import type { QQInvocation } from './tool-bridge';
import type { QQAffinity } from './affinity';
import { buildStickerGalleryReply } from './gallery-reply';
import { memberCardRequest } from './member-card';
import { buildMemberCardReply } from './member-card-reply';
import { answerSocial } from './social-agent';
import { attachQuotedImages } from './vision';
import { withAbort } from './with-abort';

type Services = {
  config: V2Config;
  client: OneBotClient;
  tasks: QQTasks;
  memory: QQMemberMemory;
  history: QQMemberHistory;
  favorites?: QQFavoriteStickers;
  media: QQMedia;
  galleryHistory: StickerGalleryHistory;
  affinity?: QQAffinity;
};

type RoutedReply = {
  plan: ReplyPlan;
  textOnly?: boolean;
  preview?: { page: number; files: readonly string[] };
};

function textReply(text: string): RoutedReply {
  return { plan: { action: 'reply', text, voice: false }, textOnly: true };
}

export async function routeReply(
  context: QQInvocation, message: ContextMessage, selfQQ: string,
  gallery: StickerGalleryRequest | undefined, services: Services,
): Promise<RoutedReply> {
  const { config, client, tasks, memory, history, favorites, media, galleryHistory } = services;
  const { groupId: group, signal } = context;
  signal.throwIfAborted();
  void favorites?.refresh();
  if (config.mode === 'echo') return textReply('我在，V2群聊连接正常。');
  if (gallery) {
    return buildStickerGalleryReply(gallery, message, signal, config.media.stickers.enabled ? favorites : undefined, galleryHistory);
  }
  const card = memberCardRequest(message, selfQQ, context.trigger !== 'proactive');
  if (card) {
    const reply = await buildMemberCardReply(card, group, signal, { client, memory, history, gateway: config.gateway });
    if (reply) return textReply(reply);
  }
  if (message.chatTargetQQ) {
    try {
      const target = message.chatTargetQQ;
      const info = await withAbort(client.call('get_group_member_info', {
        group_id: group, user_id: target, no_cache: true,
      }, 8000), signal) as { user_id?: unknown; group_id?: unknown; card?: unknown; nickname?: unknown };
      if (String(info?.user_id) !== target || (info.group_id !== undefined && String(info.group_id) !== group)) {
        throw new Error('QQ_CHAT_TARGET_INVALID');
      }
      const name = String(info.card || info.nickname || target).replace(/[\r\n]/g, ' ').slice(0, 60);
      context.chatTarget = { qq: target, name };
      context.memberMemory = memory.context(group, message.userId, context.messages, [target]);
    } catch {
      signal.throwIfAborted();
      return textReply('暂时没能确认这位成员在本群，请重新从群成员列表选中对方再试一次。');
    }
  }
  if (context.forceReply || context.trigger !== 'proactive') {
    context.messages = await attachQuotedImages(context.messages, context.sourceMessageId, group,
      messageId => client.call('get_msg', { message_id: messageId }, 10000), signal);
  }
  signal.throwIfAborted();
  context.affinity = services.affinity?.get(group, context.chatTarget?.qq ?? context.requesterQQ);
  if (!context.chatTarget) context.pastDialogue = () => history.recall(message, context.messages);
  const plan = await answerSocial(config, context, tasks, media.catalog());
  if (context.affinity?.designerName) {
    plan.text = plan.text.replace(
      /(^|[，,。！!？?\n）)])(\s*)(?:亲爱的|親愛的)?(?:我的)?(?:设计师(?:大人)?|設計師(?:大人)?|主人|主上)(?=[，,。！!？?\s：:]|你|您|$)/g,
      '$1$2搭档',
    );
  }
  return { plan };
}
