import { app } from 'electron';
import path from 'node:path';
import type { QQFavoriteStickers } from './favorite-stickers';
import type { ContextMessage } from './group-context';
import type { ReplyPlan } from './media';
import { withAbort } from './with-abort';
import { GALLERY_PAGE_SIZE, galleryPageFiles, renderStickerGallery, type StickerGalleryHistory, stickerPositionIndex, type StickerGalleryRequest } from './sticker-gallery';

export async function buildStickerGalleryReply(
  request: StickerGalleryRequest,
  message: ContextMessage,
  signal: AbortSignal,
  favorites: QQFavoriteStickers | undefined,
  galleryHistory: StickerGalleryHistory,
): Promise<{ plan: ReplyPlan; preview?: { page: number; files: string[] } }> {
  const reply = (text: string) => ({ plan: { action: 'reply', text, voice: false } satisfies ReplyPlan });
  if (!favorites) return reply('我的 QQ 表情收藏预览还没启用。');
  try {
    const previous = request.kind === 'send'
      ? galleryHistory.find(message.groupId, message.userId, message.replyToMessageId, request.page) : undefined;
    const page = request.page ?? previous?.page ?? 1;
    let files = favorites.previewFiles();
    if (!files.length && !previous) {
      await withAbort(favorites.refresh(), signal);
      files = favorites.previewFiles();
    }
    const pageFiles = previous?.files ?? galleryPageFiles(files, page);
    if (!pageFiles.length) {
      const pages = Math.ceil(files.length / GALLERY_PAGE_SIZE);
      return reply(pages ? `表情收藏共有 ${pages} 页，请指定第 1 到第 ${pages} 页。` : '我暂时还没有读到可展示的 QQ 收藏表情。');
    }
    if (request.kind === 'send') {
      const index = stickerPositionIndex(request.position);
      const file = pageFiles[index];
      if (!file) return reply(`第 ${page} 页只有 ${pageFiles.length} 张表情，每行最多 6 张，请按图上的编号再选。`);
      const { plan } = reply(`第 ${page} 页第 ${index + 1} 个表情。`);
      return { plan: { ...plan, stickerId: 'qqfav_' + path.basename(file, path.extname(file)), selectedFavorite: true } };
    }
    const { image, pages } = await renderStickerGallery(app.getAppPath(), files, page, signal);
    if (!image) return reply('这一页没有读到可展示的 QQ 收藏表情。');
    const { plan } = reply(`收藏第 ${page} / ${pages} 页。可以直接指定页码，或回复这张图说“发第 7 个”“发第 2 行第 1 列”。`);
    return {
      plan: { ...plan, generatedImage: { base64: image.toString('base64'), mime: 'image/png' } },
      preview: { page, files: [...pageFiles] },
    };
  } catch {
    signal.throwIfAborted();
    console.warn('[QQ] sticker gallery capture failed');
    return reply('这次没能生成收藏预览，请稍后再试。');
  }
}
