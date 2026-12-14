import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const GALLERY_COLUMNS = 6;
export const GALLERY_PAGE_SIZE = GALLERY_COLUMNS * 4;
type GalleryResult = { image?: Buffer; pages: number };

type StickerPosition = { row: number; column: number } | { number: number };
export type StickerGalleryRequest =
  | { kind: 'view'; page: number; needsContext: boolean }
  | { kind: 'send'; page?: number; position: StickerPosition; needsContext: boolean };
type Preview = { page: number; files: readonly string[]; requester: string; messageId?: string };

const digit = '[零〇一二两兩三四五六七八九]';
const ordinal = (unit: string) => new RegExp(String.raw`第\s*(-?\d+|${digit}?十${digit}?|${digit})\s*(?:${unit})`);
const pagePattern = ordinal('[页頁]');
const rowPattern = ordinal('行');
const columnPattern = ordinal('列');
const numberPattern = ordinal('[个個张張枚]');
const chineseDigits = '零一二三四五六七八九';
function ordinalValue(match: RegExpExecArray): number {
  const token = match[1].replace(/[两兩]/g, '二').replace(/〇/g, '零');
  if (!token.includes('十')) return /^-?\d+$/.test(token) ? Number(token) : chineseDigits.indexOf(token);
  const [tens, ones] = token.split('十');
  return 10 * (tens ? chineseDigits.indexOf(tens) : 1) + (ones ? chineseDigits.indexOf(ones) : 0);
}

export function stickerGalleryRequest(text: string): StickerGalleryRequest | undefined {
  const request = text.normalize('NFKC').trim();
  if (/(?:别|別|不要|不用|不想|不必).{0,8}(?:看|发|發|展示|截图|截圖|表情|第)/.test(request)) return;
  const mentionsCollection = /表情(?:包|收藏|库|庫)|收藏(?:的)?表情/.test(request);
  const pageMatch = pagePattern.exec(request);
  const page = pageMatch ? ordinalValue(pageMatch) : undefined;
  const row = rowPattern.exec(request), column = columnPattern.exec(request), number = numberPattern.exec(request);
  const remainder = request.replace(pagePattern, '').replace(rowPattern, '').replace(columnPattern, '').replace(numberPattern, '')
    .replace(/[\s\p{P}]/gu, '');
  const position = row && column ? { row: ordinalValue(row), column: ordinalValue(column) }
    : number ? { number: ordinalValue(number) } : undefined;
  const mentionsSticker = mentionsCollection || /表情/.test(request);
  const action = remainder.replace(/(?:你(?:的)?|我的|收藏(?:的)?|表情包?|其中|相[册冊]|[里裡裏]的?)/g, '');
  const simpleRequest = /^(?:帮我|幫我|请|請|给我|給我|直接|我想|我要|要|把|快点|快點|发|發|发送|發送|发我|發我|出来|出來|来|來|看|看看|查看|打开|打開|展示|一下|吧|的)*$/.test(action);
  if (position && simpleRequest) {
    return { kind: 'send', page, position, needsContext: !mentionsSticker && page === undefined };
  }
  if (row || column || number) return;
  if (page !== undefined && (mentionsCollection || simpleRequest)) return { kind: 'view', page, needsContext: !mentionsCollection };
  if (mentionsCollection && /(?:看看|看一下|看一眼|想看|查看|展示|亮出|截图|截圖|截.{0,3}图|截.{0,3}圖|打开|打開|界面|面板|列表|一览|一覽|收藏夹|收藏夾)|(?:发|發|晒|曬).{0,6}(?:你(?:的)?|收藏)/.test(request)) {
    return { kind: 'view', page: 1, needsContext: false };
  }
}

export function stickerPositionIndex(position: StickerPosition): number {
  if ('number' in position) return position.number - 1;
  if (position.row < 1 || position.row > GALLERY_PAGE_SIZE / GALLERY_COLUMNS
    || position.column < 1 || position.column > GALLERY_COLUMNS) return -1;
  return (position.row - 1) * GALLERY_COLUMNS + position.column - 1;
}

export function galleryPageFiles(files: readonly string[], page: number): string[] {
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.ceil(files.length / GALLERY_PAGE_SIZE)) return [];
  return files.slice((page - 1) * GALLERY_PAGE_SIZE, page * GALLERY_PAGE_SIZE);
}

export class StickerGalleryHistory {
  private previews = new Map<string, Preview[]>();

  add(group: string, preview: Preview): void {
    this.previews.set(group, [preview, ...(this.previews.get(group) ?? []).slice(0, 31)]);
  }

  find(group: string, requester: string, quotedId?: string, page?: number): Preview | undefined {
    const entries = (this.previews.get(group) ?? []).filter(preview => page === undefined || preview.page === page);
    return (quotedId && entries.find(preview => preview.messageId === quotedId)) || entries.find(preview => preview.requester === requester) || entries[0];
  }

  hasMessage(group: string, id: string): boolean {
    return this.previews.get(group)?.some(preview => preview.messageId === id) ?? false;
  }
}

export function renderStickerGallery(root: string, files: readonly string[], page: number, signal: AbortSignal): Promise<GalleryResult> {
  signal.throwIfAborted();
  const pages = Math.ceil(files.length / GALLERY_PAGE_SIZE);
  const tiles = galleryPageFiles(files, page);
  if (!tiles.length) return Promise.resolve({ pages });
  const portableNode = path.join(root, 'node-portable', 'node.exe');
  const node = existsSync(portableNode) ? portableNode : process.platform === 'win32' ? 'node.exe' : 'node';

  // The desktop also uses native image libraries. A crash in the gallery's
  // native renderer must leave the desktop and QQ connection running.
  return new Promise((resolve, reject) => {
    const child = execFile(node, [__filename], {
      windowsHide: true, encoding: 'buffer', maxBuffer: 3 * 1024 * 1024, timeout: 20000, signal,
    }, (error, image) => {
      if (error) reject(new Error('STICKER_GALLERY_PROCESS_FAILED'));
      else resolve({ pages, image: image.length ? image : undefined });
    });
    child.stdin?.on('error', () => { /* The process exit handler reports a failed render. */ });
    child.stdin?.end(JSON.stringify({ tiles, page, pages, total: files.length }));
  });
}

async function renderPage(tiles: string[], page: number, pages: number, total: number): Promise<Buffer | undefined> {
  const { default: sharp } = await import('sharp');
  const columns = GALLERY_COLUMNS;
  const padding = 24, tile = 96, gap = 12, gridTop = 94;
  const layers: Array<{ input: Buffer; left: number; top: number }> = [];
  const labels: string[] = [];
  for (let offset = 0; offset < tiles.length; offset += columns) {
    const row = tiles.slice(offset, offset + columns);
    const images = await Promise.all(row.map(async file => {
      try {
        return await sharp(file, { limitInputPixels: 16_000_000 })
          .resize(tile - 12, tile - 12, { fit: 'contain', background: '#ffffff' })
          .flatten({ background: '#ffffff' })
          .extend({ top: 6, bottom: 6, left: 6, right: 6, background: '#ffffff' })
          .png().toBuffer();
      } catch { return undefined; }
    }));
    for (const [column, input] of images.entries()) {
      if (!input) continue;
      const left = padding + column * (tile + gap), top = gridTop + offset / columns * (tile + gap);
      layers.push({ input, left, top });
      const x = left + tile - 25, y = top + tile - 21;
      labels.push(`<rect x="${x}" y="${y}" width="22" height="18" rx="4" fill="#142f4d"/><text x="${x + 11}" y="${y + 13}" fill="#fff" font-family="sans-serif" font-size="12" text-anchor="middle">${offset + column + 1}</text>`);
    }
  }
  if (!layers.length) return;
  const count = layers.length;
  const [title, status] = await Promise.all([
    sharp({ text: { text: '<span foreground="#142f4d">芙宁娜的 QQ 表情收藏</span>', font: 'Microsoft YaHei UI 19', rgba: true } }).png().toBuffer(),
    sharp({ text: { text: `<span foreground="#385475">第 ${page} / ${pages} 页 · 显示 ${count} 张 · 共 ${total} 张</span>`, font: 'Microsoft YaHei UI 12', rgba: true } }).png().toBuffer(),
  ]);
  const width = padding * 2 + columns * (tile + gap) - gap;
  const height = gridTop + Math.ceil(tiles.length / columns) * (tile + gap) - gap + padding;
  const numbers = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels.join('')}</svg>`);
  return sharp({ create: { width, height, channels: 3, background: '#eaf3fe' } })
    .composite([{ input: title, left: padding, top: 22 }, { input: status, left: padding, top: 58 }, ...layers, { input: numbers, left: 0, top: 0 }])
    .png().toBuffer();
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => { input += chunk; });
  process.stdin.once('end', () => {
    void (async () => {
      const { tiles, page, pages, total } = JSON.parse(input) as { tiles: string[]; page: number; pages: number; total: number };
      const image = await renderPage(tiles, page, pages, total);
      if (image) process.stdout.write(image);
    })().catch(() => { process.exitCode = 1; });
  });
}
