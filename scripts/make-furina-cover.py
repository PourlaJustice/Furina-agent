"""Local vocals separation -> Seed-VC singing conversion -> instrumental remix.
No lyrics generation, remote voice API, QQ sending, or desktop playback.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import contextlib

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / 'vendor' / 'furina-singing'
SEED = ENGINE / 'seed-vc-main'
MPV = ROOT / 'vendor' / 'netease-music-mcp' / 'mpv.exe'


def run(args, cwd=None, timeout=1800):
    result = subprocess.run([str(a) for a in args], cwd=cwd, timeout=timeout,
                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                   text=True, encoding='utf-8', errors='replace',
                   creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    if result.stdout:
        print(result.stdout[-20000:], flush=True)
    result.check_returncode()


def ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def decode(source, target, start=0, seconds=300, mono=False):
    run([ffmpeg(), '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
         '-ss', str(start), '-i', source, '-t', str(seconds), '-vn',
         '-ac', '1' if mono else '2', '-ar', '44100', '-c:a', 'pcm_s16le', target], timeout=90)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--reference', type=Path, default=ROOT / 'voice' / 'ref' / '01_初次见面.mp3')
    parser.add_argument('--id', default='la-vaguelette')
    parser.add_argument('--title', default='轻涟')
    parser.add_argument('--aliases', default='轻涟,輕漣,轻链,輕鏈,La vaguelette')
    parser.add_argument('--start', type=float, default=0)
    parser.add_argument('--seconds', type=float, default=300)
    parser.add_argument('--steps', type=int, default=30)
    parser.add_argument('--preview', action='store_true')
    parser.add_argument('--device', choices=['auto', 'cuda', 'cpu'], default='auto')
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    import re
    if not re.fullmatch('[a-z0-9-]{1,60}', args.id) or not 0 <= args.start <= 600 or not 1 <= args.seconds <= 300 or not 10 <= args.steps <= 50:
        parser.error('invalid song id / start / seconds / steps')
    if not args.source.is_file() or not args.reference.is_file() or not (SEED / 'inference.py').is_file():
        parser.error('source, reference or Seed-VC is missing')
    import urllib.request
    existing_proxy = urllib.request.getproxies().get('http')
    if existing_proxy:
        os.environ['HTTPS_PROXY'] = existing_proxy
        os.environ['HTTP_PROXY'] = existing_proxy
    if args.offline:
        os.environ['HF_HUB_OFFLINE'] = '1'
        os.environ['TRANSFORMERS_OFFLINE'] = '1'
    os.environ['HF_HOME'] = str(ENGINE / 'hf-cache')
    os.environ['TORCH_HOME'] = str(ENGINE / 'torch-cache')
    os.environ['MPLCONFIGDIR'] = str(ENGINE / 'mpl-cache')
    os.environ['HF_HUB_DISABLE_XET'] = '1'
    os.environ['HF_HUB_DISABLE_SYMLINKS_WARNING'] = '1'
    os.environ['HF_HUB_DOWNLOAD_TIMEOUT'] = '120'
    # Use the machine's network configuration; the installer supplies an explicit
    # HTTP proxy scheme only if it is needed by the existing system proxy.
    device = args.device
    if device == 'auto':
        import torch
        device = 'cuda' if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] >= 3500 * 1024 * 1024 else 'cpu'
    if device == 'cpu':
        os.environ['CUDA_VISIBLE_DEVICES'] = '-1'
    os.environ['OMP_NUM_THREADS'] = '4'
    os.environ['MKL_NUM_THREADS'] = '4'
    print('Selected device: ' + device, flush=True)
    work_root = ROOT / 'voice' / 'singing-work'
    work_root.mkdir(parents=True, exist_ok=True)
    fingerprint = hashlib.sha256(args.source.read_bytes() + args.reference.read_bytes() +
        json.dumps([args.start, args.seconds, args.steps]).encode()).hexdigest()[:16]
    with contextlib.nullcontext(work_root / ('render-' + fingerprint)) as temp:
        work = Path(temp)
        work.mkdir(exist_ok=True)
        print('[1/4] Decode source and voice reference', flush=True)
        decode(args.source.resolve(), work / 'song.wav', args.start, args.seconds)
        decode(args.reference.resolve(), work / 'furina.wav', 0, 12, True)
        print('[2/4] Separate vocals and accompaniment (Demucs)', flush=True)
        stem = work / 'stems' / 'htdemucs' / 'song'
        if not all((stem / name).is_file() and (stem / name).stat().st_size > 1000 for name in ['vocals.wav', 'no_vocals.wav']):
            run([sys.executable, '-m', 'demucs', '--two-stems', 'vocals', '-n', 'htdemucs',
                 '--shifts', '0', '--segment', '7', '-d', device, '-o', work / 'stems', work / 'song.wav'])
        print('[3/4] Convert isolated singing to Furina reference voice (Seed-VC)', flush=True)
        run([sys.executable, SEED / 'inference.py', '--source', stem / 'vocals.wav',
             '--target', work / 'furina.wav', '--output', work / 'converted',
             '--diffusion-steps', args.steps, '--length-adjust', '1.0', '--inference-cfg-rate', '0.7',
             '--f0-condition', 'True', '--auto-f0-adjust', 'False', '--semi-tone-shift', '0', '--fp16', 'True' if device == 'cuda' else 'False'], cwd=SEED)
        generated = list((work / 'converted').glob('*.wav'))
        if len(generated) != 1:
            raise RuntimeError('conversion output missing or ambiguous')
        print('[4/4] Mix converted vocals with accompaniment and encode', flush=True)
        import soundfile as sf
        import numpy as np
        from scipy.signal import resample_poly
        vocals, sr = sf.read(generated[0], always_2d=True)
        backing, backing_sr = sf.read(stem / 'no_vocals.wav', always_2d=True)
        if backing_sr != sr:
            import math
            factor = math.gcd(sr, backing_sr)
            backing = resample_poly(backing, sr // factor, backing_sr // factor, axis=0)
        length = min(len(vocals), len(backing))
        if abs(len(vocals) - len(backing)) / sr > 1 or length < sr:
            raise RuntimeError('converted vocals not aligned')
        mixed = vocals[:length] * 1.1 + backing[:length] * 0.8
        mixed *= min(1, 0.95 / max(float(np.max(np.abs(mixed))), 0.001))
        sf.write(work / 'mix.wav', mixed, sr)
        covers = ROOT / 'qq-media' / 'covers'
        covers.mkdir(parents=True, exist_ok=True)
        file_id = args.id + ('-preview' if args.preview else '')
        target = covers / (file_id + '.mp3')
        temporary = covers / (file_id + '.pending.mp3')
        run([ffmpeg(), '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
             '-i', work / 'mix.wav', '-c:a', 'libmp3lame', '-b:a', '96k',
             '-ac', '1', '-ar', '24000', temporary], timeout=90)
        data = temporary.read_bytes()
        if not 512 <= len(data) <= 5 * 1024 * 1024:
            raise RuntimeError('encoded audio size invalid')
        temporary.replace(target)
        result = {'id': file_id, 'title': args.title, 'aliases': args.aliases.split(','),
                  'file': target.name, 'sha256': hashlib.sha256(data).hexdigest(),
                  'seconds': length / sr, 'engine': 'seed-vc'}
        # Preview is for listening only, never silently registered as a full song.
        if not args.preview:
            manifest_file = covers / 'manifest.json'
            old = json.loads(manifest_file.read_text(encoding='utf-8-sig')) if manifest_file.exists() else {'version': 1, 'items': []}
            old['items'] = [entry for entry in old['items'] if entry['id'] != args.id] + [result]
            pending = covers / 'manifest.pending.json'
            pending.write_text(json.dumps(old, ensure_ascii=False, indent=2), encoding='utf-8')
            pending.replace(manifest_file)
        print(json.dumps({'ok': True, 'output': str(target), 'seconds': round(length / sr, 2),
                          'registered': not args.preview, 'realQQMessagesSent': 0}, ensure_ascii=False))


if __name__ == '__main__':
    main()
