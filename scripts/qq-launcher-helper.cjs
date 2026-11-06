// 只读取本机配置和健康状态；不向群发送消息，不输出Token。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
function load(root) {
  const settings = json(path.join(root, 'qq-launcher.json'));
  const qq = json(path.join(root, 'qq-bot.json'));
  if (qq.enabled !== true) throw new Error('QQ_DISABLED');
  if (!['echo', 'chat', 'agent'].includes(qq.mode)) throw new Error('QQ_MODE_INVALID');
  if (typeof qq.token !== 'string' || !qq.token.trim()) throw new Error('ONEBOT_TOKEN_EMPTY');
  const ws = new URL(qq.wsUrl);
  if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(ws.hostname) || ws.pathname !== '/') throw new Error('ONEBOT_URL_INVALID');
  if (!Array.isArray(qq.allowedGroups) || !qq.allowedGroups.length) throw new Error('GROUPS_EMPTY');
  const napcat = path.resolve(settings.napcatDirectory);
  const version = json(path.join(napcat, 'versions/config.json')).curVersion;
  if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error('NAPCAT_VERSION_INVALID');
  const configDirectory = path.join(napcat, 'versions', version, 'resources/app/napcat/config');
  const webui = json(path.join(configDirectory, 'webui.json'));
  let botQQ = String(settings.botQQ ?? '').trim();
  if (!botQQ) {
    const accounts = fs.readdirSync(configDirectory).filter((file) => /^onebot11_\d+\.json$/.test(file)).flatMap((file) => {
      const conf = json(path.join(configDirectory, file));
      const match = (conf.network?.websocketServers ?? []).some((server) =>
        server.enable && Number(server.port) === Number(ws.port || 80) && server.token === qq.token);
      return match ? [file.match(/^onebot11_(\d+)\.json$/)[1]] : [];
    });
    if (accounts.length !== 1) throw new Error('BOT_ACCOUNT_NOT_UNIQUE');
    botQQ = accounts[0];
  }
  if (!/^\d{5,15}$/.test(botQQ)) throw new Error('BOT_ACCOUNT_INVALID');
  const timeout = Math.min(600, Math.max(30, Number(settings.startupTimeoutSeconds) || 180));
  return { settings, qq, ws, webui, timeout, botQQ, napcat, configDirectory };
}

function runtime(root) {
  const file = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE, 'AppData/Roaming'), 'furina-agent/qq-bot/runtime.json');
  let state = null;
  try { state = json(file); } catch { /* 旧版本或尚未启动 */ }
  return { file, state, fresh: !!state && Date.now() - state.updatedAt < 45_000 && Date.now() >= state.updatedAt };
}

function fingerprint(root) {
  const entries = [];
  function visit(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) { const stat = fs.statSync(file); entries.push(`${path.relative(root, file)}:${stat.size}:${stat.mtimeMs}`); }
    }
  }
  visit(path.join(root, 'src'));
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.main.json', 'tsconfig.preload.json', 'vite.config.ts']) {
    const stat = fs.statSync(path.join(root, file)); entries.push(`${file}:${stat.size}:${stat.mtimeMs}`);
  }
  return createHash('sha256').update(entries.sort().join('\n')).digest('hex');
}

function inspect(root) {
  const value = load(root);
  const stamp = fingerprint(root);
  let previous = null;
  try { previous = json(path.join(root, 'dist/qq-launcher-build.json')); } catch { /* 首次构建 */ }
  const outputs = ['dist/main/main/index.js', 'dist/main/main/qq/index.js', 'dist/preload/preload/index.js', 'dist/renderer/index.html'];
  const needsBuild = previous?.fingerprint !== stamp || outputs.some((file) => !fs.existsSync(path.join(root, file)));
  const status = runtime(root);
  return {
    ok: true, root, napcatDirectory: value.napcat,
    napcatBoot: path.join(value.napcat, 'NapCatWinBootMain.exe'),
    napcatConfigDirectory: value.configDirectory,
    botQQ: value.botQQ, qqExecutable: value.settings.qqExecutable,
    mode: value.qq.mode, allowedGroups: value.qq.allowedGroups,
    conversationVersion: value.qq.conversation?.version || 1,
    qqConfigStamp: createHash('sha256').update(JSON.stringify(value.qq)).digest('hex'),
    webUiPort: value.webui.port, startupTimeoutSeconds: value.timeout,
    openQQ: value.settings.openQQ !== false,
    napcatSingleProcess: value.settings.napcatSingleProcess === true,
    electron: path.join(root, 'node_modules/electron/dist/electron.exe'),
    needsBuild, fingerprint: stamp,
    runtimeFile: status.file, runtime: status.state, runtimeFresh: status.fresh,
    qqModuleStamp: fs.existsSync(path.join(root, 'dist/main/main/qq/index.js'))
      ? fs.statSync(path.join(root, 'dist/main/main/qq/index.js')).mtimeMs : 0,
  };
}

function probeOneBot(root, Socket = WebSocket) {
  const value = load(root);
  return new Promise((resolve) => {
    let finished = false;
    let socket;
    const results = {};
    const finish = (result) => {
      if (finished) return; finished = true; clearTimeout(timer);
      try { socket?.close(); } catch { /* 已关闭 */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ready: false, reason: 'ONEBOT_TIMEOUT' }), 4000);
    const url = new URL(value.qq.wsUrl); url.searchParams.set('access_token', value.qq.token);
    try { socket = new Socket(url); } catch { finish({ ready: false, reason: 'ONEBOT_CONNECT_FAILED' }); return; }
    socket.addEventListener('open', () => {
      for (const action of ['get_login_info', 'get_status']) socket.send(JSON.stringify({ action, params: {}, echo: action }));
    });
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (!['get_login_info', 'get_status'].includes(message.echo)) return;
      if (message.status !== 'ok' || Number(message.retcode) !== 0) {
        finish({ ready: false, reason: 'ONEBOT_API_FAILED', retcode: Number(message.retcode) }); return;
      }
      results[message.echo] = message.data;
      if (results.get_login_info && results.get_status) {
        const identityMatches = String(results.get_login_info.user_id) === value.botQQ;
        const online = results.get_status.online === true;
        finish({ ready: identityMatches && online, online, identityMatches,
          reason: !identityMatches ? 'BOT_ACCOUNT_MISMATCH' : !online ? 'QQ_OFFLINE' : 'READY' });
      }
    });
    socket.addEventListener('error', () => finish({ ready: false, reason: 'ONEBOT_UNAVAILABLE' }));
    socket.addEventListener('close', () => finish({ ready: false, reason: 'ONEBOT_CLOSED' }));
  });
}

async function probeWebUi(root, fetcher = fetch) {
  const { webui } = load(root);
  const base = `http://127.0.0.1:${webui.port}/api`;
  try {
    const response = await fetcher(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: createHash('sha256').update(webui.token + '.napcat').digest('hex') }),
      signal: AbortSignal.timeout(4000),
    });
    const auth = await response.json();
    if (!auth.data?.Credential) return { reachable: true, ready: false, reason: auth.data?.require2FA ? 'WEBUI_2FA_REQUIRED' : 'WEBUI_AUTH_REQUIRED' };
    const login = await fetcher(base + '/QQLogin/CheckLoginStatus', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.data.Credential}` },
      body: '{}', signal: AbortSignal.timeout(4000),
    });
    const state = (await login.json()).data ?? {};
    return { reachable: true, ready: state.isLogin === true && state.coreReady === true,
      phase: state.loginPhase, hasQRCode: !!state.qrcodeurl };
  } catch { return { reachable: false, ready: false, reason: 'WEBUI_UNAVAILABLE' }; }
}

async function cli() {
  const command = process.argv[2];
  const root = path.resolve(process.argv[3] || path.join(__dirname, '..'));
  if (command === 'inspect') return inspect(root);
  if (command === 'onebot') return await probeOneBot(root);
  if (command === 'webui') return await probeWebUi(root);
  if (command === 'mark-built') {
    fs.writeFileSync(path.join(root, 'dist/qq-launcher-build.json'), JSON.stringify({ fingerprint: fingerprint(root), builtAt: Date.now() }, null, 2));
    return { ok: true };
  }
  throw new Error('COMMAND_INVALID');
}
module.exports = { load, inspect, fingerprint, probeOneBot, probeWebUi };
if (require.main === module) cli().then((result) => console.log(JSON.stringify(result))).catch((error) => {
  const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'CONFIG_OR_FILES_INVALID';
  console.log(JSON.stringify({ ok: false, reason: code })); process.exitCode = 1;
});
