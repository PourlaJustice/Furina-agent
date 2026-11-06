import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app } from 'electron';

export type QQSongAudio = { id: string; title: string; artist: string; url: string; startSeconds: number; seconds: number };
export function isSongRequest(text: string): boolean {
  if (/谁唱|誰唱|谁演唱|誰演唱|歌手是|歌词.{0,8}(?:意思|含义|含義)|怎么唱|怎麼唱|会唱歌吗|會唱歌嗎|唱歌.{0,12}(?:技巧|练习|練習|教学|教學|原理|好处|好處)/.test(text)) return false;
  if (!/唱|点歌|點歌|歌曲/.test(text) && /(?:来一段|來一段).{0,12}(?:介绍|介紹|自我|英文|英语|英語|文字|台词|臺詞|朗读|朗讀|故事|笑话|笑話|相声|相聲|语音|語音)/.test(text)) return false;
  if (/(?:不要|别|別|不许|不許|不想).{0,5}唱/.test(text)) return false;
  return /(?:唱一|唱首|唱段|唱句|唱个|唱個|唱歌给|唱歌給|你倒是.{0,4}唱|给我.{0,5}唱|給我.{0,5}唱|帮我.{0,5}唱|幫我.{0,5}唱|请.{0,5}唱|請.{0,5}唱|能不能.{0,5}唱|快唱|你来唱|你來唱|来一段|來一段|来一首|來一首|点歌|點歌|放一首|播放.{1,40}(?:歌|曲)|发.{0,8}歌曲语音|發.{0,8}歌曲語音)|(?:^|[，,。！!：:\s])唱.{1,40}|^唱[啊呀吧呗唄！!。]*$/.test(text);
}
export function trustedSongURL(raw: string): string {
  const url = new URL(raw);
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || !['music.126.net', 'music.163.com'].some(d => url.hostname === d || url.hostname.endsWith('.' + d))) throw new Error('QQ_SONG_URL_INVALID');
  return url.toString();
}
export async function encodeSongClip(bytes: Buffer, start: number, seconds: number, signal: AbortSignal): Promise<Buffer> {
  if (!bytes.length || bytes.length > 12 * 1024 * 1024 || !Number.isFinite(start) || start < 0 || start > 600 || !Number.isFinite(seconds) || seconds < 1 || seconds > 30) throw new Error('QQ_SONG_LIMIT');
  if (bytes.subarray(0, 3).toString('ascii') !== 'ID3' && !(bytes[0] === 255 && (bytes[1] & 224) === 224)) throw new Error('QQ_SONG_FORMAT_INVALID');
  const tempRoot = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(tempRoot, 'furina-qq-song-'));
  if (path.dirname(path.resolve(directory)) !== path.resolve(tempRoot) || !path.basename(directory).startsWith('furina-qq-song-')) throw new Error('QQ_SONG_TEMP_INVALID');
  const input = path.join(directory, 'input.audio'), output = path.join(directory, 'clip.mp3');
  try {
    await fs.writeFile(input, bytes);
    const executable = path.join(app.getAppPath(), 'vendor', 'netease-music-mcp', 'mpv.exe');
    // Encoding mode writes to a file; it never opens the computer's audio output.
    await promisify(execFile)(executable, ['--no-config', '--load-scripts=no', '--no-video', '--no-terminal', '--really-quiet', '--demuxer=lavf', '--demuxer-lavf-format=mp3', `--start=${start}`, `--length=${seconds}`,
      '--oac=libmp3lame', '--oacopts=b=96000', '--audio-channels=mono', '--audio-samplerate=24000', '--of=mp3', `--o=${output}`, input],
      { windowsHide: true, timeout: 30000, signal, maxBuffer: 65536 });
    signal.throwIfAborted();
    const clip = await fs.readFile(output);
    if (clip.length < 512 || clip.length > 4 * 1024 * 1024) throw new Error('QQ_SONG_CLIP_INVALID');
    return clip;
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
export async function prepareSongClip(song: QQSongAudio, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(trustedSongURL(song.url), { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect: 'error' });
  if (!response.ok || !response.body || /text\/html|application\/json/.test(response.headers.get('content-type') ?? '')) throw new Error('QQ_SONG_DOWNLOAD_FAILED');
  const max = 12 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > max) { await response.body.cancel(); throw new Error('QQ_SONG_TOO_LARGE'); }
  const reader = response.body.getReader(), chunks: Buffer[] = []; let size = 0;
  try {
    while (true) { const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > max) throw new Error('QQ_SONG_TOO_LARGE'); chunks.push(Buffer.from(next.value)); }
  } finally { await reader.cancel().catch(() => {}); }
  return encodeSongClip(Buffer.concat(chunks), song.startSeconds, song.seconds, signal);
}
